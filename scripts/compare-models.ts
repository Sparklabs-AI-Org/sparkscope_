/**
 * 모델 교체 전 품질 비교 (2026-12-21, gpt-4o-mini·gpt-4.1·gpt-4o 2027-01-14 종료 대응).
 *
 * analyzer.ts의 실제 프롬프트로 같은 기사를 옛 모델과 후보 모델에 보내 비교한다. DB에는 쓰지 않는다.
 * - 심층분석: 같은 회사·같은 사안 기사 4건 + 다른 기사 2건 = 6건. 2026-08-05 비교와 같은 방식으로
 *   pitchScore 흔들림(같은 사안 4건의 최대-최소), ourTake, tone을 본다. 각 기사 2번씩 돌려 같은 기사 안의 흔들림도 본다.
 * - 1차 분류: 최근 기사 20건을 한 배치로 보내 importance·isNoise·needsDeepAnalysis가 옛 모델과 얼마나 같은지 본다.
 *
 *   npx tsx --env-file=.env.local scripts/compare-models.ts
 */
import OpenAI from 'openai';
import { prisma } from '../src/lib/prisma';
import {
  HAIKU_CLASSIFIER_SYSTEM,
  buildHaikuClassifierUserMessage,
  buildSonnetDeepSystem,
  buildSonnetDeepUserMessage,
} from '../src/lib/sparkscope/prompts';

type Cfg = { label: string; model: string; effort?: 'none' | 'low'; legacy?: boolean };
const DEEP: Cfg[] = [
  { label: 'gpt-4.1 (현재)', model: 'gpt-4.1', legacy: true },
  { label: 'gpt-6-luna none', model: 'gpt-6-luna', effort: 'none' },
  { label: 'gpt-6-luna low', model: 'gpt-6-luna', effort: 'low' },
  { label: 'gpt-6.1-terra low', model: 'gpt-6.1-terra', effort: 'low' },
];
const FAST: Cfg[] = [
  { label: 'gpt-4o-mini (현재)', model: 'gpt-4o-mini', legacy: true },
  { label: 'gpt-6-luna none', model: 'gpt-6-luna', effort: 'none' },
];
const PRICE: Record<string, [number, number]> = {
  'gpt-4.1': [2, 8], 'gpt-4o-mini': [0.15, 0.6], 'gpt-6-luna': [0.1, 0.5], 'gpt-6.1-terra': [1, 5],
};

const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
const usage: Record<string, { inTok: number; outTok: number; calls: number; ms: number }> = {};

async function call(cfg: Cfg, system: string, user: string, maxTokens: number): Promise<string> {
  const t0 = Date.now();
  const resp = await openai.chat.completions.create({
    model: cfg.model,
    ...(cfg.legacy
      ? { max_tokens: maxTokens }
      : { reasoning_effort: cfg.effort, max_completion_tokens: maxTokens + (cfg.effort === 'none' ? 0 : 2000) }),
    messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
  });
  const u = (usage[cfg.label] ??= { inTok: 0, outTok: 0, calls: 0, ms: 0 });
  u.inTok += resp.usage?.prompt_tokens ?? 0;
  u.outTok += resp.usage?.completion_tokens ?? 0;
  u.calls += 1;
  u.ms += Date.now() - t0;
  const text = resp.choices[0]?.message?.content ?? '';
  if (!text) console.log(`  ⚠️ ${cfg.label}: 빈 응답 (finish_reason=${resp.choices[0]?.finish_reason})`);
  return text;
}

function json(text: string): any {
  const m = text.match(/[[{][\s\S]*[\]}]/);
  try { return JSON.parse(m ? m[0] : text); } catch { return null; }
}

async function main() {
  const since = new Date(Date.now() - 45 * 86400_000);
  const pool = await prisma.article.findMany({
    where: { pubDate: { gte: since }, pitchScore: { gt: 0 }, bodyText: { not: null }, isNoise: false },
    select: { id: true, title: true, source: true, matchedKeyword: true, category: true, bodyText: true, pubDate: true, pitchScore: true },
    orderBy: { pubDate: 'desc' },
    take: 600,
  });
  // 같은 회사 + 3일 안 = 같은 사안 후보. 제목 단어가 가장 많이 겹치는 묶음을 고른다.
  const byKw = new Map<string, typeof pool>();
  for (const a of pool) byKw.set(a.matchedKeyword, [...(byKw.get(a.matchedKeyword) ?? []), a]);
  const words = (t: string) => new Set(t.replace(/[^\p{L}\p{N} ]/gu, ' ').split(/\s+/).filter(w => w.length >= 2));
  let best: typeof pool = [];
  let bestScore = -1;
  for (const list of byKw.values()) {
    for (const seed of list) {
      const near = list.filter(b => Math.abs(+b.pubDate - +seed.pubDate) <= 3 * 86400_000);
      if (near.length < 4) continue;
      const sw = words(seed.title);
      const ranked = near
        .map(b => ({ b, s: [...words(b.title)].filter(w => sw.has(w)).length }))
        .sort((x, y) => y.s - x.s)
        .slice(0, 4);
      const score = ranked.reduce((n, r) => n + r.s, 0);
      if (score > bestScore) { bestScore = score; best = ranked.map(r => r.b); }
    }
  }
  const others = pool.filter(a => !best.some(b => b.matchedKeyword === a.matchedKeyword)).slice(0, 2);
  const deepSet = [...best, ...others];
  console.log(`\n## 심층분석 비교 기사 ${deepSet.length}건 (같은 사안 묶음: ${best[0]?.matchedKeyword ?? '없음'} ${best.length}건)`);
  deepSet.forEach((a, i) => console.log(`${i + 1}. [${a.matchedKeyword}] ${a.title} (${a.source}, DB pitchScore ${a.pitchScore})`));

  const portfolio = (await prisma.monitoringTarget.findMany({ where: { category: 'portfolio_company', status: 'ACTIVE' }, select: { name: true } })).map(t => t.name);
  const trends = (await prisma.monitoringTarget.findMany({ where: { category: 'industry_trend', status: 'ACTIVE' }, select: { name: true } })).map(t => t.name);
  const deepSystem = buildSonnetDeepSystem(portfolio, trends);

  const results: Record<string, any[][]> = {};
  for (const cfg of DEEP) {
    results[cfg.label] = [];
    for (const a of deepSet) {
      const user = buildSonnetDeepUserMessage({ id: a.id, title: a.title, source: a.source, matchedKeyword: a.matchedKeyword, category: a.category, body: a.bodyText ?? undefined });
      const runs = [];
      for (let r = 0; r < 2; r++) runs.push(json(await call(cfg, deepSystem, user, 800)));
      results[cfg.label].push(runs);
    }
  }

  console.log('\n## pitchScore (기사별 run1/run2)');
  console.log(`| 모델 | ${deepSet.map((_, i) => `#${i + 1}`).join(' | ')} | 같은 사안 4건 폭 | 같은 기사 재실행 최대 차 | JSON 실패 |`);
  console.log(`|---|${deepSet.map(() => '---').join('|')}|---|---|---|`);
  for (const cfg of DEEP) {
    const rows = results[cfg.label];
    const sc = (x: any) => (typeof x?.pitchScore === 'number' ? x.pitchScore : null);
    const firstFour = rows.slice(0, best.length).flatMap(r => r.map(sc)).filter((n): n is number => n !== null);
    const spread = firstFour.length ? Math.max(...firstFour) - Math.min(...firstFour) : NaN;
    const rerun = Math.max(...rows.map(r => (sc(r[0]) !== null && sc(r[1]) !== null ? Math.abs(sc(r[0]) - sc(r[1])) : 0)));
    const fails = rows.flat().filter(x => !x).length;
    console.log(`| ${cfg.label} | ${rows.map(r => `${sc(r[0]) ?? '×'}/${sc(r[1]) ?? '×'}`).join(' | ')} | ${firstFour.length ? `${Math.min(...firstFour)}~${Math.max(...firstFour)} (${spread})` : '-'} | ${rerun} | ${fails} |`);
  }

  console.log('\n## ourTake · tone (run1)');
  deepSet.forEach((a, i) => {
    console.log(`\n### #${i + 1} ${a.title}`);
    for (const cfg of DEEP) {
      const x = results[cfg.label][i][0];
      console.log(`- **${cfg.label}** [${x?.tone ?? '-'}] ${x?.ourTake ?? '(없음)'}`);
    }
  });

  // ---- 1차 분류 ----
  const clsSet = await prisma.article.findMany({
    where: { pubDate: { gte: new Date(Date.now() - 7 * 86400_000) } },
    select: { id: true, title: true, source: true, matchedKeyword: true, category: true },
    orderBy: { pubDate: 'desc' },
    take: 20,
  });
  const input = clsSet.map(a => ({ id: a.id, title: a.title, source: a.source, matchedKeyword: a.matchedKeyword, matchedKeywordKind: a.category }));
  const cls: Record<string, Map<string, any>> = {};
  for (const cfg of FAST) {
    const arr = json(await call(cfg, HAIKU_CLASSIFIER_SYSTEM, buildHaikuClassifierUserMessage(input), 2000));
    cls[cfg.label] = new Map((Array.isArray(arr) ? arr : []).map((it: any) => [it.id, it]));
  }
  const [base, cand] = FAST.map(c => cls[c.label]);
  const agree = (k: string) => clsSet.filter(a => base.get(a.id)?.[k] === cand.get(a.id)?.[k]).length;
  console.log(`\n## 1차 분류 일치율 (최근 ${clsSet.length}건, gpt-4o-mini 기준)`);
  console.log(`- 응답 건수: 옛 ${base.size} / 새 ${cand.size}`);
  for (const k of ['importance', 'isNoise', 'needsDeepAnalysis']) console.log(`- ${k}: ${agree(k)}/${clsSet.length}`);
  for (const a of clsSet) {
    const b = base.get(a.id), c = cand.get(a.id);
    if (b?.importance !== c?.importance || b?.isNoise !== c?.isNoise) {
      console.log(`  · ${a.title.slice(0, 50)} — 옛 ${b?.importance}/${b?.isNoise ? '노이즈' : '-'} → 새 ${c?.importance}/${c?.isNoise ? '노이즈' : '-'}`);
    }
  }

  console.log('\n## 토큰·비용·속도');
  console.log('| 모델 | 호출 | 입력 토큰 | 출력 토큰 | 비용(USD) | 평균 응답(초) |');
  console.log('|---|---|---|---|---|---|');
  for (const [label, u] of Object.entries(usage)) {
    const model = [...DEEP, ...FAST].find(c => c.label === label)!.model;
    const [pi, po] = PRICE[model];
    console.log(`| ${label} | ${u.calls} | ${u.inTok} | ${u.outTok} | ${((u.inTok * pi + u.outTok * po) / 1e6).toFixed(4)} | ${(u.ms / u.calls / 1000).toFixed(1)} |`);
  }
  await prisma.$disconnect();
}

main().catch(async e => { console.error(e); await prisma.$disconnect(); process.exit(1); });
