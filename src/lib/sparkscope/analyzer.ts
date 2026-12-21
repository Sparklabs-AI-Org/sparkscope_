/**
 * OpenAI 기반 기사 분석기
 * 1단계: FAST 모델(models.ts)로 1차 분류 (배치 10건씩)
 * 1.5단계: 같은 사건을 다룬 중복 기사 묶기 (story-dedupe.ts) — 그룹당 1건만 심층분석
 * 2단계: DEEP 모델로 심층 분석 (needsDeepAnalysis=true인 것만)
 * 3단계: DEEP 모델로 편집자 한 줄 인사 생성
 *
 * OpenAI API 호출 실패 시 휴리스틱 fallback으로 결과 보장.
 */
import OpenAI from 'openai';
import { createHash } from 'crypto';
import { prisma } from '@/lib/prisma';
import {
  HAIKU_CLASSIFIER_SYSTEM,
  buildHaikuClassifierUserMessage,
  buildSonnetDeepSystem,
  buildSonnetDeepUserMessage,
  EDITOR_INTRO_SYSTEM,
  buildEditorIntroUserMessage,
} from './prompts';
import { hasNegativeKeyword, hasCrisisKeyword, countNegativeSignals } from './keywords-data';
import { scrapeArticleBody } from './scraper';
import { groupDuplicateStories } from './story-dedupe';
import { resolveGoogleNewsUrl } from './google-news-resolver';
import type { RawArticle, AnalyzedArticle, Importance, Tone, Category } from './types';
import { packForCategory } from './locale';
import { fastParams, deepParams } from './models';

const openai = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY!,
});

// 저비용 분류용(FAST) / 품질이 중요한 생성용(DEEP) — 모델명은 models.ts 한 곳에서 정한다.
//
// 2026-08-05 실제 기사 6건으로 gpt-4o / gpt-4.1 / gpt-5.4-mini를 같은 프롬프트로 비교한 결과:
// - 분류용은 gpt-4o-mini가 후보 중 최저 단가($0.15/$0.60 per Mtok)라 그대로 둔다.
//   gpt-5.4-nano($0.20/$1.25)로 바꾸면 오히려 비싸진다.
// - 심층분석은 gpt-4o($2.50/$10) → gpt-4.1($2.00/$8)로 교체. 더 싸면서 ourTake가
//   구체적이고("금융권 레퍼런스 확보는 …" vs gpt-4o의 "혁신적 진화를 위한 벤치마킹 기회"),
//   pitchScore도 안정적이었다(같은 사안 기사 4건에 78~87 / gpt-4o는 75~85).
// - gpt-5.4-mini는 가장 저렴($0.75/$4.50)하고 분석도 풍부했지만, 거의 동일한 기사 4건에
//   pitchScore를 46~76으로 흔들었다. 이 점수가 다이제스트 피칭 순위를 정하므로 채택하지 않았다.
//
// 2026-12-21 gpt-4o-mini·gpt-4.1·gpt-4o가 2027-01-14에 종료돼 옮겼다(models.ts). scripts/compare-models.ts로
// 같은 사안 기사 4건(딥파인 학회 발표) + 다른 기사 2건을 각 2번씩 돌린 결과:
// - 심층분석은 gpt-6.1-terra(effort low, $1/$5). 같은 사안 4건 pitchScore 78~85(폭 7), 같은 기사 재실행 차 최대 4로
//   gpt-4.1(87~93, 폭 6 / 재실행 차 5)만큼 안정적이고 비용은 약 절반. ourTake도 "공간 매핑과 AI 판단 신뢰성 연구를
//   딥파인 기술 경쟁력 홍보에 활용한다"처럼 구체적이다. 점수가 gpt-4.1보다 평균 몇 점 낮게 나온다.
// - gpt-6-luna는 가장 쌌지만($0.10/$0.50) 같은 사안 4건에 68~82(폭 14), 같은 기사를 다시 돌려도 최대 15점 흔들렸고
//   CJ 기사를 38~52로 매겨 '피칭 기회'(60점) 밖으로 밀었다. 8월 gpt-5.4-mini와 같은 이유로 심층분석에는 쓰지 않는다
//   (effort none·low 둘 다 같은 양상).
// - 분류는 gpt-6-luna(effort none). 최근 20건에서 gpt-4o-mini와 needsDeepAnalysis 20/20, isNoise 18/20,
//   importance 13/20 일치. 갈린 것은 정책 공고를 HIGH로, 연예인 건물·업계 매출 통계를 노이즈로 본 것 등이다.
type Tier = 'fast' | 'deep';

async function chatComplete(tier: Tier, system: string, userContent: string, maxTokens: number): Promise<string> {
  const resp = await openai.chat.completions.create({
    ...(tier === 'deep' ? deepParams(maxTokens) : fastParams(maxTokens)),
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: userContent },
    ],
  });
  return resp.choices[0]?.message?.content ?? '';
}

const HAIKU_BATCH_SIZE = 10;
const POSITIVE_HINTS = ['투자 유치', '상장', '협업', '계약', '돌파', '선정', '수상', 'MOU', '런칭', '개시', '진출', '기록', '성장', '확대'];
// 제목이 중립이어도 본문에 부정/위기 키워드가 이 개수 이상 겹치면 "압도적으로 부정적"으로 보고 NEGATIVE로 override.
const HOLISTIC_NEGATIVE_THRESHOLD = 3;
const VALID_TONES: Tone[] = ['POSITIVE', 'NEUTRAL', 'NEGATIVE', 'MIXED'];
const VALID_IMPORTANCE: Importance[] = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'];

/**
 * 업계 동향(industry_trend) 기사의 중요도 상한.
 *
 * 위기 규칙("소송·수사·압수수색·사망 등이 있으면 HIGH")은 프롬프트에 "포폴사/스파크랩이
 * 주어인 기사"라고 적혀 있는데, 모델이 그 범위를 넘겨 적용한다. 실제로 HL만도(대기업,
 * industry_trend) 기사가 최근 30일에 HIGH 29건·CRITICAL 1건이었다 — 하청 노동자
 * 끼임 사망과 압수수색이라는 한 사건을 열 개 매체가 쓴 것이 전부 HIGH로 올라왔다
 * (2026-09-28 소윤 지적: "스타트업도 아니고 대기업인데 싹 다 중요도 높음").
 *
 * 업계 동향 칸은 "스타트업 생태계에 무슨 일이 있나"를 보는 자리다. 대기업 한 곳의
 * 개별 사건은 그 자리에서 HIGH일 이유가 없다. 그래서 MEDIUM으로 눌러 둔다.
 *
 * 정책·제도 기사는 예외로 남긴다 — 프롬프트가 "정부 정책 발표 같은 영향력 큰 기사"를
 * HIGH로 올리라고 따로 지시하고 있고, 그건 업계 전체에 걸리는 소식이라 이 칸의
 * 목적에 맞는다.
 */
const POLICY_HINTS = /정책|제도|규제|법안|개정|시행령|예산|지원사업|공고|육성|진흥|국회|정부|부처|장관|위원회/;

function capIndustryImportance(
  category: string | undefined,
  importance: Importance,
  title: string,
): Importance {
  if (category !== 'industry_trend') return importance;
  if (importance !== 'HIGH' && importance !== 'CRITICAL') return importance;
  if (POLICY_HINTS.test(title)) return importance;
  return 'MEDIUM';
}



// LLM이 소문자("negative")나 공백 섞인 값을 줘도 정규화해서 인식. 매치 안 되면 undefined(호출부에서 기본값 처리).
function normalizeTone(raw: unknown): Tone | undefined {
  if (typeof raw !== 'string') return undefined;
  const upper = raw.trim().toUpperCase();
  return (VALID_TONES as string[]).includes(upper) ? (upper as Tone) : undefined;
}

// tone과 동일한 이유로 검증 필요: importance가 스키마 밖 값(오타·소문자·누락)이면
// computePriorityScore의 { CRITICAL, HIGH, MEDIUM, LOW } 조회가 undefined를 반환해
// priorityScore가 NaN이 되고, DB 저장(Int 컬럼) 시 전체 배치가 죽는 사고로 이어짐(2026-07-10 실제 발생).
function normalizeImportance(raw: unknown): Importance | undefined {
  if (typeof raw !== 'string') return undefined;
  const upper = raw.trim().toUpperCase();
  return (VALID_IMPORTANCE as string[]).includes(upper) ? (upper as Importance) : undefined;
}

export async function analyzeArticles(raw: RawArticle[], portfolioUniverse: string[], trendingTopics: string[]): Promise<AnalyzedArticle[]> {
  // 1단계: Haiku 1차 분류 (배치)
  const withId = raw.map((a, i) => ({ ...a, _id: `${i}` }));
  const classifications = await classifyBatch(withId);

  // 분류 결과는 아래에서 두 번(중복 묶기 + 본 루프) 쓰므로 한 번만 계산해 재사용한다.
  const clsById = new Map(withId.map(a => [a._id, classifications.get(a._id) ?? heuristicClassify(a)]));

  // 1.5단계: 심층분석 대상을 "사건" 단위로 묶는다.
  // 하나의 보도자료가 매체 여러 곳에 실리면 제목만 다른 기사가 3~7건 들어오는데,
  // 예전엔 그걸 각각 심층분석해서 같은 사건을 여러 번 결제했다(2026-08-05 확인,
  // 위베어소프트 협약 1건이 기사 4건으로 4번 분석됨). 이제 그룹당 대표 1건만 호출하고
  // 나머지는 결과를 공유한다. 실측 심층분석 호출 약 19% 감소.
  const deepCandidates = withId
    .filter(a => {
      const c = clsById.get(a._id)!;
      return !c.isNoise && c.category !== 'unrelated' && c.needsDeepAnalysis;
    })
    .map(a => ({ index: Number(a._id), title: a.title, matchedKeyword: a.matchedKeyword }));
  const storyGroups = groupDuplicateStories(deepCandidates);
  // 기사 id → 그룹 대표 기사 id. 대표는 그룹에서 가장 먼저 수집된 기사이므로
  // 아래 루프에서 항상 대표를 먼저 만나고, 그때 실제 LLM 호출이 일어난다.
  const repOf = new Map<string, string>();
  for (const g of storyGroups) for (const m of g) repOf.set(String(m.index), String(g[0]!.index));
  const deepCache = new Map<string, DeepResult>();
  if (deepCandidates.length > 0) {
    console.log(
      `[analyzer] 심층분석 대상 ${deepCandidates.length}건 → 사건 ${storyGroups.length}건 ` +
      `(중복 ${deepCandidates.length - storyGroups.length}건은 대표 분석 재사용)`
    );
  }

  // 심층분석의 고정 프리픽스 — 이 실행 내 모든 호출이 문자열을 그대로 재사용해야
  // 프롬프트 캐싱이 걸린다. 루프 안에서 다시 만들지 말 것(prompts.ts 주석 참고).
  const deepSystem = buildSonnetDeepSystem(portfolioUniverse, trendingTopics);

  const analyzed: AnalyzedArticle[] = [];

  for (const article of withId) {
    const cls = clsById.get(article._id)!;
    if (cls.isNoise || cls.category === 'unrelated') continue;

    let oneLiner: string;
    let ourTake: string | undefined;
    let tone: Tone;
    let relatedCompanies: string[];
    let pitchScore: number;
    let pitchTopic: string | undefined;
    let riskFlag: string | undefined;
    // 심층분석 대상인데 본문을 못 구해서(스크래핑 실패) title만으로 판단된 경우 — 조용히 넘기지 않고 명시적으로 플래그.
    let titleOnlyFallback = false;

    if (cls.needsDeepAnalysis) {
      // 2단계: 심층 분석 — 같은 사건의 첫 기사(대표)만 실제로 호출하고, 나머지는 그 결과를 쓴다.
      const repId = repOf.get(article._id) ?? article._id;
      let deep = deepCache.get(repId);
      if (!deep) {
        deep = await analyzeDeep(article, deepSystem);
        deepCache.set(repId, deep);
      }
      oneLiner = deep.oneLiner;
      ourTake = deep.ourTake;
      tone = deep.tone;
      relatedCompanies = deep.relatedCompanies;
      pitchScore = deep.pitchScore;
      pitchTopic = deep.pitchTopic;
      riskFlag = deep.riskFlag;
      titleOnlyFallback = !deep.bodyUsed;
    } else {
      // 휴리스틱 (애초에 심층분석 대상이 아님 — 본문 시도 자체를 안 하므로 "실패"가 아니라 정상 동작)
      oneLiner = `${article.matchedKeyword} 관련 — ${article.source}`;
      tone = heuristicTone(article.title);
      relatedCompanies = [article.matchedKeyword];
      pitchScore = 0;
    }

    analyzed.push({
      ...article,
      importance: cls.importance,
      tone,
      oneLiner,
      ourTake,
      relatedCompanies,
      pitchScore,
      pitchTopic,
      riskFlag,
      isNoise: false,
      noiseReason: undefined,
      priorityScore: computePriorityScore(article, cls.importance, tone),
      titleOnlyFallback,
    });
  }

  return analyzed;
}

// ===== Haiku 1차 분류 =====
async function classifyBatch(articles: Array<RawArticle & { _id: string }>): Promise<Map<string, ClassificationResult>> {
  const results = new Map<string, ClassificationResult>();
  const batches = chunk(articles, HAIKU_BATCH_SIZE);

  for (const batch of batches) {
    const input = batch.map(a => ({
      id: a._id,
      title: a.title,
      source: a.source,
      matchedKeyword: a.matchedKeyword,
      matchedKeywordKind: a.category,
      ...(a.companyDesc ? { companyDesc: a.companyDesc } : {}),
    }));

    try {
      const text = await chatComplete('fast', HAIKU_CLASSIFIER_SYSTEM, buildHaikuClassifierUserMessage(input), 2000);
      const parsed = JSON.parse(extractJson(text));
      for (const item of parsed) {
        const importance = normalizeImportance(item.importance);
        if (item.importance !== undefined && importance === undefined) {
          console.error('[analyzer] LLM returned unrecognized importance value:', item.importance);
        }
        const titleOf = batch.find(b => b._id === item.id)?.title ?? '';
        results.set(item.id, {
          category: item.category,
          importance: capIndustryImportance(item.category, importance ?? 'MEDIUM', titleOf),
          isNoise: item.isNoise,
          noiseReason: item.noiseReason,
          needsDeepAnalysis: item.needsDeepAnalysis,
        });
      }
    } catch (e) {
      console.error('[analyzer] Haiku batch failed, falling back to heuristic:', e);
      for (const a of batch) results.set(a._id, heuristicClassify(a));
    }
  }
  return results;
}

// collector가 이미 스크래핑했으면 재사용, 없으면 심층분석 대상(needsDeepAnalysis=true, 소수)에 한해
// 여기서 직접 시도. 네이버 재검색 폴백은 안 함(collector 전용 인프라) — 실패하면 title-only로 진행.
async function ensureBody(article: RawArticle): Promise<string | undefined> {
  if (article.body) return article.body;
  try {
    let link = article.link;
    if (link.includes('news.google.com')) {
      const resolved = await resolveGoogleNewsUrl(link);
      if (!resolved) return undefined;
      link = resolved;
    }
    const scraped = await scrapeArticleBody(link);
    return scraped?.text;
  } catch {
    return undefined;
  }
}

// ===== Sonnet 심층 분석 =====
async function analyzeDeep(article: RawArticle & { _id: string }, deepSystem: string): Promise<DeepResult> {
  // catch 블록에서도 본문 기반 휴리스틱을 쓸 수 있게 try 밖에서 선언.
  let body: string | undefined;
  try {
    body = await ensureBody(article);
    const userContent = buildSonnetDeepUserMessage(
      { id: article._id, title: article.title, source: article.source, matchedKeyword: article.matchedKeyword, category: article.category, body },
    );
    const text = await chatComplete('deep', deepSystem, userContent, 800);
    const parsed = JSON.parse(extractJson(text));

    const normalized = normalizeTone(parsed.tone);
    if (parsed.tone !== undefined && normalized === undefined) {
      console.error('[analyzer] LLM returned unrecognized tone value:', parsed.tone);
    }
    let tone: Tone = normalized ?? 'NEUTRAL';
    // 제목만 보면 중립이어도 본문에 부정/위기 신호가 압도적으로 많으면 강제로 NEGATIVE.
    // LLM이 본문을 보고도 놓치는 경우에 대한 안전망.
    if (tone === 'NEUTRAL' && body && countNegativeSignals(body) >= HOLISTIC_NEGATIVE_THRESHOLD) {
      tone = 'NEGATIVE';
    }

    return {
      oneLiner: parsed.oneLiner ?? article.title,
      ourTake: parsed.ourTake,
      tone,
      relatedCompanies: parsed.relatedCompanies ?? [article.matchedKeyword],
      pitchScore: parsed.pitchScore ?? 0,
      pitchTopic: parsed.pitchTopic,
      riskFlag: parsed.riskFlag,
      bodyUsed: !!body,
    };
  } catch (e) {
    console.error('[analyzer] Sonnet deep failed, falling back:', e);
    return {
      oneLiner: `${article.matchedKeyword} — ${article.title.slice(0, 25)}`,
      tone: heuristicTone(article.title, body),
      relatedCompanies: [article.matchedKeyword],
      pitchScore: 0,
      bodyUsed: false,
    };
  }
}

// ===== 편집자 한 줄 인사 =====
// 공백 포함 280자 이내로, 문장이 중간에 잘리지 않게 완결된 문장 단위로 마무리하는 하드 가드.
const EDITOR_INTRO_MAX = 280;
export function clampEditorIntro(text: string, max = EDITOR_INTRO_MAX): string {
  const t = (text ?? '').trim();
  if (t.length <= max) return t;
  const head = t.slice(0, max);
  // 마지막 문장 종결부(. ! ? 또는 '다.' 등) 기준으로 자름 — <strong> 태그가 열린 채 끝나지 않게 보정
  const lastEnd = Math.max(head.lastIndexOf('. '), head.lastIndexOf('! '), head.lastIndexOf('? '),
    head.lastIndexOf('.'), head.lastIndexOf('!'), head.lastIndexOf('?'));
  let out = lastEnd > 40 ? head.slice(0, lastEnd + 1) : head.trim();
  // 닫히지 않은 <strong> 태그가 있으면 닫아줌
  const opens = (out.match(/<strong>/g) || []).length;
  const closes = (out.match(/<\/strong>/g) || []).length;
  if (opens > closes) out += '</strong>';
  return out.trim();
}

// ===== TOP3 최종 검증 (다이제스트 발송 직전, 가장 눈에 띄는 3자리만) =====
// 규칙 기반 필터를 다 통과해도 "제목에 회사명이 있지만 실제 내용은 무관"한 경우까지는 못
// 잡는다. TOP3는 전사 발송 메일에서 제일 눈에 띄는 자리라, 저비용 모델로 한 번 더 검증한다.
// 후보 여러 건을 한 번에 묶어 호출 비용을 최소화하고, API 실패 시 규칙 기반 순위로 조용히
// 폴백해 발송 자체가 막히지 않게 한다(2026-08-06).
const TOP3_VERIFY_SYSTEM = `당신은 스파크랩 다이제스트 메일의 최종 검수자입니다.
아래 각 기사 제목이 대괄호로 표시된 회사/주제에 대한 "진짜" 보도인지 판단하세요.
무효(invalid) 처리 기준 — 다음 중 하나라도 확실히 해당하면 invalid:
- 광고·홍보성 문구, 스포츠·연예 기사, 사진 캡션
- 명시된 회사와 이름만 같고 실제로는 무관한 대상(동명이인 등)
- 여러 기관을 나열하는 문장에서 그 회사가 주어가 아닌 단순 언급
애매하면(진짜 관련 있어 보이면) valid로 판단하세요 — 확실한 근거가 있을 때만 invalid 처리.
응답은 반드시 valid JSON 배열로만, 다른 설명 없이: [{"index": 0, "valid": true}, ...]`;

interface Top3Candidate { title: string; category: string; matchedKeyword: string; }

async function verifyTop3Candidates(candidates: Top3Candidate[]): Promise<boolean[]> {
  const userContent = candidates
    .map((c, i) => `${i}. [${c.category}/${c.matchedKeyword}] ${c.title}`)
    .join('\n');
  const text = await chatComplete('fast', TOP3_VERIFY_SYSTEM, userContent, 500);
  const cleaned = text.replace(/```json\n?|```/g, '').trim();
  const parsed = JSON.parse(cleaned) as { index: number; valid: boolean }[];
  return candidates.map((_, i) => parsed.find(p => p.index === i)?.valid ?? true);
}

// pool: rankTop3Pool()이 이미 우선순위(스파크랩 > 포트폴리오 > 그 외)·회사당 1건으로 정리해둔
// 후보 목록(슬라이스 전). 앞에서부터 배치로 검증해 유효한 것만 채우고, 한 배치에서 count개가
// 안 채워지면 다음 배치(순위상 다음 후보 — 스파크랩·포트폴리오가 떨어지면 자연히 AC·VC까지)로
// 계속 내려가며 검증한다. "상위 8건만 검증하고 모자라면 그 뒤 미검증분으로만 채운다"던 예전
// 방식은 풀 자체가 8건 이하면 채울 데가 없어 TOP1~2건으로 끝나는 날이 있었다
// (2026-08-10, 실사용 피드백으로 발견). 최소 count개는 채우는 게 목표.
export async function pickVerifiedTop3<T extends Top3Candidate>(pool: T[], count = 3): Promise<T[]> {
  if (pool.length === 0) return [];
  const BATCH = count + 5; // 배치당 여유 있게 검증
  const verified: T[] = [];
  const rejected: T[] = [];
  let offset = 0;
  try {
    while (verified.length < count && offset < pool.length) {
      const batch = pool.slice(offset, offset + BATCH);
      const validFlags = await verifyTop3Candidates(batch);
      batch.forEach((c, i) => (validFlags[i] ? verified : rejected).push(c));
      offset += batch.length;
    }
    if (rejected.length > 0) {
      console.warn(`[analyzer] TOP3 검증 탈락 ${rejected.length}건:`, rejected.map(c => c.title));
    }
    if (verified.length >= count) return verified.slice(0, count);
    // 풀 전체를 다 검증했는데도 count개가 안 되면(=진짜 후보 자체가 그만큼 없는 날) 탈락분으로라도
    // 채워 발송이 아예 비지 않게 한다.
    return [...verified, ...rejected].slice(0, count);
  } catch (e) {
    console.error('[analyzer] TOP3 검증 실패, 규칙 기반 순위로 폴백:', e);
    return pool.slice(0, count);
  }
}

export async function generateEditorIntro(top3: AnalyzedArticle[]): Promise<string> {
  if (top3.length === 0) return '오늘은 주목할 만한 보도가 적은 날입니다. 업계 동향만 가볍게 확인해보세요.';
  try {
    const userContent = buildEditorIntroUserMessage(top3.map(a => ({
      title: a.title,
      category: a.category,
      source: a.source,
      ourTake: a.ourTake,
    })));
    const text = await chatComplete('deep', EDITOR_INTRO_SYSTEM, userContent, 300);
    return clampEditorIntro(text);
  } catch (e) {
    console.error('[analyzer] editor intro failed:', e);
    const top1 = top3[0];
    const pos = top3.filter(a => a.tone === 'POSITIVE').length;
    const mood = pos >= 2 ? '긍정적 보도가 우세한 흐름입니다' : '주목할 이슈가 이어지는 흐름입니다';
    return clampEditorIntro(`오늘은 <strong>${top1.title}</strong> 보도가 가장 눈에 띕니다. 전반적으로 ${mood}. 관련 포트폴리오사와의 연결 지점을 본부에서 함께 살펴볼 시점입니다.`);
  }
}

// ===== 위기 원인 요약 (대시보드 실시간 위기 감지 카드용) =====
// 포트폴리오사별 부정 기사 제목들을 보고 "원인" 한 줄을 요약. 실패 시 null(호출부 fallback).
const CRISIS_CAUSE_SYSTEM = `당신은 스파크랩 커뮤니케이션 본부의 PR 애널리스트입니다.
특정 포트폴리오사에 대한 부정 논조 기사 제목들을 보고, 지금 무슨 일이 벌어지고 있는지 "원인"을 한 문장으로 요약합니다.
원칙: 두괄식, 사실만(과장·추측 금지), 제목에 없는 내용 지어내지 않기.
응답은 반드시 valid JSON 객체로, 추가 설명 없이.`;

export async function summarizeCrisisCause(company: string, titles: string[]): Promise<string | null> {
  if (titles.length === 0) return null;
  try {
    const userContent = `회사: ${company}
부정 기사 제목들:
${titles.map((t, i) => `${i + 1}. ${t}`).join('\n')}

이 기사들의 공통 원인/이슈를 한국어 한 문장(70자 이내)으로 요약해주세요.
"해당 원인은 ○○○, ○○○ 등으로 ~입니다." 형태의 자연스러운 서술을 권장합니다.
출력 스키마: {"cause": "..."}
JSON 객체만 반환:`;
    const text = await chatComplete('fast', CRISIS_CAUSE_SYSTEM, userContent, 200);
    const parsed = JSON.parse(extractJson(text));
    const cause = typeof parsed?.cause === 'string' ? parsed.cause.trim() : '';
    return cause.length > 0 ? cause : null;
  } catch (e) {
    console.error('[analyzer] crisis cause summary failed, using fallback:', e);
    return null;
  }
}

// 위기 카드가 여러 건일 때 대시보드 상단에 붙이는 전체 요약 (개별 카드 원인들을 한 번 더 종합).
const CRISIS_OVERVIEW_SYSTEM = `당신은 스파크랩 커뮤니케이션 본부의 PR 애널리스트입니다.
여러 포트폴리오사에서 동시에 감지된 부정 이슈 목록을 보고, 지금 상황을 한눈에 파악할 수 있도록 2~3문장(총 120자 이내)으로 종합 요약합니다.
원칙: 두괄식, 사실만(과장·추측 금지), 입력에 없는 내용 지어내지 않기.
응답은 반드시 valid JSON 객체로, 추가 설명 없이.`;

export async function summarizeCrisisOverview(
  crises: { company: string; negCount: number; cause: string }[],
): Promise<string | null> {
  if (crises.length === 0) return null;
  try {
    const userContent = `위기 감지된 포트폴리오사 목록:
${crises.map((c, i) => `${i + 1}. ${c.company} (부정 기사 ${c.negCount}건) — ${c.cause}`).join('\n')}

출력 스키마: {"overview": "..."}
JSON 객체만 반환:`;
    // 포트폴리오 탭을 열 때마다 불려 캐시가 없었다(2026-11-02) — 같은 위기 목록이면 저장한 요약을 그대로 쓴다.
    const key = createHash('sha1').update(userContent).digest('hex');
    const kind_key = { kind: 'crisis_overview', key };
    const hit = await prisma.dashboardInsight.findUnique({ where: { kind_key }, select: { value: true } }).catch(() => null);
    if (hit?.value) return hit.value;
    const text = await chatComplete('fast', CRISIS_OVERVIEW_SYSTEM, userContent, 200);
    const parsed = JSON.parse(extractJson(text));
    const overview = typeof parsed?.overview === 'string' ? parsed.overview.trim() : '';
    if (!overview) return null;
    await prisma.dashboardInsight.upsert({ where: { kind_key }, create: { ...kind_key, value: overview }, update: { value: overview, computedAt: new Date() } }).catch(() => {});
    return overview;
  } catch (e) {
    console.error('[analyzer] crisis overview summary failed, using fallback:', e);
    return null;
  }
}

// ===== 휴리스틱 fallback =====
function heuristicClassify(article: RawArticle): ClassificationResult {
  return {
    category: article.category,
    importance: article.basePriority >= 90 ? 'HIGH' : article.basePriority >= 60 ? 'MEDIUM' : 'LOW',
    isNoise: false,
    needsDeepAnalysis: article.category === 'sparklabs_self' || article.category === 'portfolio_company',
  };
}

export function heuristicTone(title: string, body?: string): Tone {
  // [5] data 폴더 키워드 규칙 우선 — 부정 키워드 리스트 + 위기 키워드 리스트 모두 신호로 사용.
  if (hasNegativeKeyword(title) || hasCrisisKeyword(title)) return 'NEGATIVE';

  const isPos = POSITIVE_HINTS.some(k => title.includes(k));

  // 제목은 중립·긍정 힌트가 없어도, 본문에 부정/위기 신호가 압도적으로 많으면 NEGATIVE로 override.
  if (!isPos && body && countNegativeSignals(body) >= HOLISTIC_NEGATIVE_THRESHOLD) {
    return 'NEGATIVE';
  }

  if (isPos) return 'POSITIVE';

  return 'NEUTRAL';
}

// 중요도·매체·신선도·부정톤 보너스를 다 더하면 최대 80점까지 붙는데, 카테고리 기본점수
// 차이(포폴사 70 vs 경쟁사 50 = 20점)보다 훨씬 커서, "위기 뉴스"면 무슨 카테고리든 포폴사를
// 뒤집어버리는 문제가 있었다(2026-08-12, 실사용 확인 — 한국산업은행 국고채 담합 의혹·HL만도
// 사망사고 같은 경쟁사(AC·VC) 스캔들 기사가 "최근 수집 기사" 상단을 다 차지하고, 정작 포폴사
// 정상 소식은 밀려남).
// 처음엔 15로 걸었는데, 그러면 경쟁사(50+15=65)가 포폴사 최저치(70+0=70)보다 항상 낮아져서
// 아무리 중요한 경쟁사 기사도 절대 상위에 못 올라오는 반대쪽 문제가 생겼다(2026-08-12,
// 실사용 확인 — "완전히 없애면 어떡해, 중간중간 섞여야지"). 50으로 완화해, 정말 중요·최신·
// 부정 톤이 겹친 "진짜 큰 기사"만 카테고리 한 단계를 뒤집을 수 있게 하고, 나머지 평범한
// 기사는 여전히 카테고리 기본점수 순서를 따르게 한다. 경쟁사 쪽 전체 노출량은 이 상한이
// 아니라 fetchRecentTabArticles의 후보 수(dashboard/page.tsx)로 별도 제한한다 — "최근
// 수집 기사"엔 주요 기사만, 전체 목록은 업계 모니터링 탭에서 보는 구조.
const PRIORITY_BONUS_CAP = 50;

function computePriorityScore(article: RawArticle, importance: Importance, tone: Tone): number {
  // ?? 0 안전망: importance가 검증을 뚫고 스키마 밖 값으로 들어와도 NaN 대신 0점 처리.
  // (NaN이 DB Int 컬럼에 들어가면 upsert가 예외를 던져 그 회차 저장이 전부 실패했던 사고가 있었음)
  const base = article.basePriority || 0;
  const impBonus = { CRITICAL: 30, HIGH: 20, MEDIUM: 10, LOW: 0 }[importance] ?? 0;
  // 메이저 매체 가중치 — 로케일 팩이 판정한다. 한국은 고정 목록, 대만은 Tier 1·2.
  // 예전엔 여기 한국 매체 목록이 하드코딩돼 있어 聯合報·工商時報가 실려도 0점이었다.
  const mediaBonus = packForCategory(article.category).media.isMajor(article.source) ? 15 : 0;
  // 신선도
  const ageHrs = (Date.now() - article.pubDate.getTime()) / (1000 * 60 * 60);
  const freshBonus = ageHrs < 24 ? 15 : ageHrs < 48 ? 8 : 0;
  // 부정 톤 가중치 (위기 감지)
  const toneBonus = tone === 'NEGATIVE' ? 20 : 0;
  const bonus = Math.min(impBonus + mediaBonus + freshBonus + toneBonus, PRIORITY_BONUS_CAP);
  return base + bonus;
}

// ===== 유틸 =====
function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

function extractJson(text: string): string {
  // ```json ... ``` 블록 또는 평문 JSON 모두 대응
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
  if (fence) return fence[1];
  // 첫 [ 또는 { 부터 끝까지
  const first = Math.min(
    text.indexOf('[') === -1 ? Infinity : text.indexOf('['),
    text.indexOf('{') === -1 ? Infinity : text.indexOf('{'),
  );
  return text.slice(first === Infinity ? 0 : first);
}

interface ClassificationResult {
  category: Category | 'unrelated';
  importance: Importance;
  isNoise: boolean;
  noiseReason?: string;
  needsDeepAnalysis: boolean;
}

interface DeepResult {
  oneLiner: string;
  ourTake?: string;
  tone: Tone;
  relatedCompanies: string[];
  pitchScore: number;
  pitchTopic?: string;
  riskFlag?: string;
  bodyUsed: boolean;
}
