// 펀드 레이더 기준 자료 만들기 — 공시 등록부 + 모태 자조합 + 기사에서 뽑은 사실(원문 대조를 마친 것)을 한 줄로 합친다.
//
//   npx tsx scripts/fund-radar/build.ts --registry <벤처투자조합 현황.csv> --registry-asof 2026-07-31 \
//     --kvic <모태 자조합 현황.csv> --kvic-asof 2025-12-31 --kvic-gp <자조합 운용사 구분.csv>
//
// 파일은 공공데이터포털에서 받는다(로그인 없이 가능): 15168082(벤처투자조합 현황) · 15123555(모태 자조합) · 3060708(운용사 구분).
// 기사 사실은 data/fund-radar/news-facts.json 에 쌓여 있고 이 스크립트는 읽기만 한다. DB에는 손대지 않는다.
import { readFileSync, writeFileSync } from 'fs';
import { emptyTags, fundKey, houseKey, mergeTags, minusTags, MOTHER_FUND_NAME, officialTags, readTags, spellKey, statedTime } from '../../src/lib/sparkscope/fund-radar/text';
import { investEndDate } from '../../src/lib/sparkscope/fund-invest-period';
import type { Evidence, RadarFund, SourceRef } from '../../src/lib/sparkscope/fund-radar/types';

const DIR = 'data/fund-radar';
const arg = (k: string) => { const i = process.argv.indexOf(`--${k}`); const v = i > 0 ? process.argv[i + 1] : undefined; if (!v) throw new Error(`--${k} 값이 필요합니다`); return v; };
const DAY = 86_400_000;
const gap = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);

/** 따옴표를 지키는 CSV 읽기. 포털 파일은 CP949인 경우가 많다. */
function csv(path: string): Record<string, string>[] {
  const buf = readFileSync(path);
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { text = new TextDecoder('euc-kr').decode(buf); }
  const rows: string[][] = []; let row: string[] = [], cell = '', q = false;
  const s = text.replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (q) { if (c === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell.replace(/\r$/, '')); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const head = rows.shift()!.map(h => h.trim());
  return rows.filter(r => r.length > 1).map(r => Object.fromEntries(head.map((h, i) => [h, (r[i] ?? '').trim()])));
}
/** 열 이름이 파일마다 조금씩 달라 앞부분으로 찾는다 */
const col = (r: Record<string, string>, ...starts: string[]) => { for (const st of starts) { const k = Object.keys(r).find(x => x.startsWith(st)); if (k) return r[k]!; } throw new Error(`열을 찾지 못했습니다: ${starts.join('/')}`); };

interface Fact {
  fund: string | null; gps: string[]; sizeEok: number | null; stage: 'CLOSED' | 'GP_SELECTED' | 'ANNOUNCED'; stageQuote: string | null;
  kind: 'CHILD' | 'MOTHER'; purposes: string[]; managers: string[]; lps: string[]; program: string | null;
  vehicle: 'NEWTECH' | 'VC' | null; investYears: number | null; investQuote: string | null; url: string; outlet: string; date: string; title: string;
  /** 사람이 기사를 읽고 공시에 있는 비슷한 시기 조합과 다른 펀드(해외 결성 등)라고 확인한 것 */
  distinct?: boolean;
}

const regAsOf = arg('registry-asof'), kvicAsOf = arg('kvic-asof');
const REG: SourceRef = { label: '벤처투자조합 현황(공공데이터포털)', url: 'https://www.data.go.kr/data/15168082/fileData.do', asOf: regAsOf };
const KVIC: SourceRef = { label: '모태펀드 자조합 현황(한국벤처투자)', url: 'https://www.data.go.kr/data/15123555/fileData.do', asOf: kvicAsOf };
const gpSplit = (s: string) => s.split(/\s*[/,]\s*/).map(x => x.trim()).filter(Boolean);
const idOf = (p: string, name: string) => `${p}_${fundKey(name)}`;
const base = (o: Partial<RadarFund> & Pick<RadarFund, 'id' | 'name' | 'gps' | 'formed' | 'formedKind' | 'origins'>): RadarFund => ({
  vehicle: 'VC', stage: 'CLOSED', maturity: null, sizeEok: null, investPeriod: null, managers: [], lps: [], purposes: [], tags: emptyTags(), nameTags: emptyTags(),
  officialLabels: [], sources: [], articles: [], ...o,
});

// ① 등록부 — 앞으로 투자기간이 남아 있을 조합만(추정 종료일이 기준일 이후)
const funds: RadarFund[] = [];
const skipped = { mother: 0, ended: 0 };
const everyName = new Map<string, string>(); // 이미 끝난 조합까지 포함한 전체 이름 → 등록일
for (const r of csv(arg('registry'))) {
  const name = col(r, '조합명'), formed = col(r, '등록일'), maturity = col(r, '만기일') || null, purpose = col(r, '목적구분');
  everyName.set(fundKey(name), formed);
  if (purpose === '재간접펀드' || MOTHER_FUND_NAME.test(name) || col(r, '회사명') === '한국벤처투자') { skipped.mother++; continue; }
  const end = investEndDate(formed, maturity);
  if (end && end < regAsOf) { skipped.ended++; continue; }
  if (!end && gap(formed, regAsOf) > 5 * 365) { skipped.ended++; continue; }
  funds.push(base({
    id: idOf('r', name), name, gps: gpSplit(col(r, '회사명')), formed, formedKind: 'REGISTERED', maturity, sizeEok: Math.round(Number(col(r, '결성총액')) / 1e7) / 10 || null,
    officialLabels: [purpose, col(r, '지원구분'), col(r, '투자분야구분')].filter(x => x && x !== '해당없음' && x !== '일반/중소/벤처일반'), origins: ['REGISTRY'], sources: [REG],
  }));
}
const byKey = new Map(funds.map((f, i) => [fundKey(f.name), i] as const));

// ② 모태 자조합 — 실제 결성일을 알려 주고, 모태펀드가 LP라는 근거가 된다. 신기술사가 굴리는 자조합은 등록부에 없다.
const newtechGp = new Set(csv(arg('kvic-gp')).filter(r => col(r, '펀드운용사 구분') === '신기술사').map(r => houseKey(col(r, '펀드운용사명'))));
let kvicHit = 0, kvicNew = 0;
for (const r of csv(arg('kvic'))) {
  const name = col(r, '조합명'), formed = col(r, '조합결성일'), gp = col(r, '대표GP'), size = Math.round(Number(col(r, '결성총액')) / 10) / 10 || null;
  const lp = { name: '모태펀드(한국벤처투자)', program: null, src: KVIC };
  const i = byKey.get(fundKey(name));
  if (i != null) {
    const f = funds[i]!; kvicHit++;
    funds[i] = { ...f, formed, formedKind: 'FORMED', lps: [...f.lps, lp], origins: [...f.origins, 'KVIC'], sources: [...f.sources, KVIC] };
  } else if (gap(formed, regAsOf) < 5 * 365 && !MOTHER_FUND_NAME.test(name)) {
    // 만기를 모르는 펀드는 통상 최소 투자기간(3년)이 지나지 않은 것만 싣는다
    if (gap(formed, regAsOf) > 3 * 365 || gp === '한국벤처투자') continue;
    kvicNew++; byKey.set(fundKey(name), funds.length);
    funds.push(base({ id: idOf('k', name), name, gps: gpSplit(gp), vehicle: newtechGp.has(houseKey(gp)) ? 'NEWTECH' : 'OTHER', formed, formedKind: 'FORMED', sizeEok: size, lps: [lp], origins: ['KVIC'], sources: [KVIC] }));
  }
}

// ③ 기사 — 같은 펀드를 찾아 주목적·LP·매니저를 붙이고, 공시에 없는 결성 완료 펀드는 새로 만든다.
const SUFFIX = /(벤처투자조합|신기술사업투자조합|신기술투자조합|신기술조합|사모투자합자회사|투자조합|벤처펀드|펀드|조합)$/;
const core = (s: string) => fundKey(s).replace(SUFFIX, '');
const ho = (s: string) => /(\d+)\s*호/.exec(s)?.[1] ?? null;
const year = (s: string) => /(20\d\d)/.exec(s)?.[1] ?? null;
const conflict = (a: string, b: string) => (ho(a) != null && ho(b) != null && ho(a) !== ho(b)) || (year(a) != null && year(b) != null && year(a) !== year(b));
/** 조합명에서 하우스 이름을 뺀 나머지 — 기사에서 하우스를 다르게 적어도 맞출 수 있다 */
function stem(name: string, gps: string[]): string {
  let k = core(name);
  for (const g of gps) for (const w of [fundKey(g), houseKey(g), houseKey(g).replace(/(인베스트먼트|벤처스|벤처투자|파트너스|캐피탈|자산운용|투자파트너스|벤처파트너스)$/, ''), fundKey(g).replace(/(인베스트먼트|벤처스|벤처투자|파트너스|캐피탈|자산운용|투자파트너스|벤처파트너스)$/, '')]) if (w.length >= 2) k = k.replace(w, '');
  return k;
}
/** 두 이름이 공통으로 가진 가장 긴 토막의 길이 — 공동 GP 표기가 달라도 '경기레벨업'처럼 고유한 부분은 같다 */
function common(a: string, b: string): number {
  const x = core(a), y = core(b); let best = 0;
  for (let i = 0; i < x.length; i++) for (let n = best + 1; i + n <= x.length && y.includes(x.slice(i, i + n)); n++) best = n;
  return best;
}
/** 이름에 종류가 적혀 있으면 그것을 따른다 */
const vehicleOf = (x: Fact) => x.vehicle ?? (/신기술(사업)?(투자)?조합/.test(x.fund ?? '') ? 'NEWTECH' : /벤처투자조합/.test(x.fund ?? '') ? 'VC' : 'OTHER');
const houses = funds.map(f => new Set(f.gps.map(houseKey)));
const log: string[] = [];
function match(x: Fact): { i: number; how: string } | null {
  const gp = new Set(x.gps.map(houseKey));
  const sameGp = (i: number) => [...(houses[i] ?? [])].some(g => gp.has(g));
  if (x.fund) {
    const e = byKey.get(fundKey(x.fund));
    if (e != null) return { i: e, how: '이름' };
    const sp = funds.findIndex(f => spellKey(f.name) === spellKey(x.fund!));
    if (sp >= 0) return { i: sp, how: '이름(알파벳 읽기)' };
    const c = core(x.fund);
    if (c.length >= 6) {
      const h = funds.flatMap((f, i) => (core(f.name) === c && (gp.size === 0 || sameGp(i)) ? [i] : []));
      if (h.length === 1) return { i: h[0]!, how: '이름(꼬리말 차이)' };
    }
  }
  const near = (i: number) => { const d = gap(funds[i]!.formed, x.date); return d >= -60 && d <= 240; };
  if (x.fund) {
    const s = stem(x.fund, x.gps);
    if (s.replace(/\d+호?/g, '').length >= 2) {
      const h = funds.flatMap((f, i) => {
        if (!sameGp(i) || conflict(f.name, x.fund!)) return [];
        // 한쪽에만 '2호'가 있으면 다른 호수일 수 있다 — 금액이 거의 같을 때만 같은 펀드로 본다
        const n1 = Number(ho(f.name) ?? 1), n2 = Number(ho(x.fund!) ?? 1);
        if (n1 !== n2 && !(x.sizeEok != null && f.sizeEok != null && Math.abs(f.sizeEok - x.sizeEok) <= x.sizeEok * 0.05)) return [];
        // 선정 소식이면 결성은 그 뒤에 일어난다 — 이미 있던 펀드에 붙이지 않는다
        if (x.stage !== 'CLOSED' && x.date && gap(x.date, f.formed) < -30) return [];
        const t = stem(f.name, f.gps);
        return t === s || (s.length >= 4 && t.length >= 4 && (t.includes(s) || s.includes(t))) ? [i] : [];
      });
      const pick = h.length > 1 ? h.filter(near) : h;
      if (pick.length === 1 && (x.sizeEok == null || funds[pick[0]!]!.sizeEok == null || x.stage !== 'CLOSED' || Math.abs(funds[pick[0]!]!.sizeEok! - x.sizeEok) <= x.sizeEok * 0.5)) return { i: pick[0]!, how: '하우스+이름 일부' };
    }
  }
  if (x.stage === 'CLOSED' && x.sizeEok != null) {
    const h = funds.flatMap((f, i) => (sameGp(i) && near(i) && f.sizeEok != null && Math.abs(f.sizeEok - x.sizeEok!) <= Math.max(1, x.sizeEok! * 0.01) && !(x.fund && conflict(f.name, x.fund)) ? [i] : []));
    if (h.length === 1) return { i: h[0]!, how: '하우스+규모+시점' };
    const best = x.fund ? h.filter(i => common(funds[i]!.name, x.fund!) >= 4) : [];
    if (best.length === 1) return { i: best[0]!, how: '하우스+규모+시점+이름 토막' };
  }
  return null;
}
function attach(f: RadarFund, x: Fact): void {
  const ev = (quote: string): Evidence => ({ quote, url: x.url, outlet: x.outlet, date: x.date || null, title: x.title });
  if (x.stage === 'CLOSED' && f.stage !== 'CLOSED') { const t = statedTime(x.stageQuote ?? '', x.fund ?? '', x.date); f.stage = 'CLOSED'; f.formed = t && t !== 'OLD' ? t : x.date; f.formedKind = t && t !== 'OLD' ? 'STATED' : 'REPORTED'; f.sizeEok = x.sizeEok; f.targetEok = null; houses[funds.indexOf(f)] = new Set(x.gps.map(houseKey)); }
  for (const p of x.purposes) if (!f.purposes.some(q => fundKey(q.quote).includes(fundKey(p)) || fundKey(p).includes(fundKey(q.quote)))) f.purposes.push(ev(p));
  for (const m of x.managers) if (!f.managers.some(y => y.name === m)) f.managers.push({ name: m, src: ev(x.stageQuote ?? x.title) });
  for (const l of x.lps) {
    if (/모태\s*펀드|한국벤처투자/.test(l) && f.lps.some(y => /모태펀드/.test(y.name))) { const y = f.lps.find(z => /모태펀드/.test(z.name))!; if (!y.program && x.program) { y.program = x.program; y.src = ev(x.stageQuote ?? x.title); } continue; }
    if (!f.lps.some(y => houseKey(y.name) === houseKey(l))) f.lps.push({ name: l, program: x.program, src: ev(x.stageQuote ?? x.title) });
  }
  if (x.lps.length === 0 && x.program && !f.lps.some(y => y.program === x.program)) f.lps.push({ name: '출자사업 선정', program: x.program, src: ev(x.stageQuote ?? x.title) });
  if (!f.investPeriod && x.investYears && x.investQuote) f.investPeriod = { years: x.investYears, src: ev(x.investQuote) };
  if (x.vehicle === 'NEWTECH' && f.origins[0] !== 'REGISTRY') f.vehicle = 'NEWTECH';
  if (!f.articles.some(a => a.url === x.url)) f.articles.push(ev(x.stageQuote ?? x.title));
  if (!f.origins.includes('NEWS')) f.origins.push('NEWS');
}

/** 이름만으로 어떤 펀드인지 알 수 없는 것 */
const vague = (n: string) => stem(n, []).replace(/제?\d+(차|호)?|fund|[ivx]+$/gi, '').length < 3;

const facts = (JSON.parse(readFileSync(`${DIR}/news-facts.json`, 'utf8')) as Fact[]).filter(x => x.kind === 'CHILD' && !MOTHER_FUND_NAME.test(x.fund ?? '')).sort((a, b) => a.date.localeCompare(b.date));
const NEWS_TO = facts.map(x => x.date).sort().pop() ?? regAsOf;
const how: Record<string, number> = {};
const left: Fact[] = [];
for (const x of facts) {
  const m = match(x);
  if (!m) { left.push(x); continue; }
  how[m.how] = (how[m.how] ?? 0) + 1;
  if (m.how !== '이름') log.push(`${m.how}\t${x.fund ?? '-'} / ${x.gps.join(',')} / ${x.sizeEok ?? '-'}억 / ${x.date}\t→ ${funds[m.i]!.name} / ${funds[m.i]!.gps.join(',')} / ${funds[m.i]!.sizeEok}억 / ${funds[m.i]!.formed}`);
  attach(funds[m.i]!, x);
  // 공시 기준일 뒤에 추가로 모은 돈(멀티 클로징)은 기사에만 있다 — 이름이 정확히 같을 때만 늘어난 금액을 따른다
  const f = funds[m.i]!;
  if (/^이름(\(알파벳 읽기\))?$/.test(m.how) && x.stage === 'CLOSED' && x.date > regAsOf && x.sizeEok != null && f.sizeEok != null && x.sizeEok > f.sizeEok * 1.01) { log.push(`증액\t${f.name} ${f.sizeEok}→${x.sizeEok}억 / ${x.url}\t${x.stageQuote}`); f.sizeEok = x.sizeEok; }
}
let created = 0, preClose = 0;
const dropped: string[] = [], weeded: string[] = [];
const unsure = new Set<string>(); // 애매해서 뺀 이름 — 나중 기사로 다시 들어오면 날짜까지 틀린다
// 사람이 기사를 읽고 '새 펀드가 아니다'라고 확인한 이름 — { 이름: 이유 }
const excluded = new Set(Object.keys(JSON.parse(readFileSync(`${DIR}/exclude.json`, 'utf8')) as Record<string, string>).map(fundKey));
for (const x of left) {
  if (x.stage === 'GP_SELECTED' && x.gps.length && (x.fund || x.program) && gap(x.date, NEWS_TO) <= 365) {
    // 결성 전 펀드 — 화면에는 안 나오고 API에서 fundStage=GP_SELECTED로 부를 때만 나온다
    const name = x.fund ?? `${x.program} (${x.gps.join('·')})`;
    const i = byKey.get(fundKey(name));
    if (i != null) { attach(funds[i]!, x); continue; }
    const hs = new Set(x.gps.map(houseKey));
    const same = (f: RadarFund) => f.gps.some(g => hs.has(houseKey(g)));
    // 같은 선정 소식을 매체마다 다른 사업명으로 적는다 — 하우스가 같고 두 달 안이며 사업명이 겹치면 한 건이다
    const dup = funds.find(f => f.stage === 'GP_SELECTED' && same(f) && Math.abs(gap(f.formed, x.date)) <= 60 && (f.targetEok == null || x.sizeEok == null || Math.abs(f.targetEok - x.sizeEok) <= x.sizeEok * 0.1) && common(f.name.split(' (')[0]!, name.split(' (')[0]!) >= 4);
    if (dup) { attach(dup, x); if (dup.targetEok == null) dup.targetEok = x.sizeEok; continue; }
    const f = base({ id: idOf('n', name), name, gps: x.gps, stage: 'GP_SELECTED', vehicle: vehicleOf(x), formed: x.date, formedKind: 'REPORTED', targetEok: x.sizeEok, origins: ['NEWS'] });
    attach(f, x); byKey.set(fundKey(name), funds.length); houses.push(new Set()); funds.push(f); preClose++;
    continue;
  }
  if (x.stage !== 'CLOSED' || x.gps.length === 0 || !x.fund) continue;
  const again = match(x); // 앞에서 새로 만든 펀드의 다른 기사
  if (again) { attach(funds[again.i]!, x); continue; }
  if (!x.date || vague(x.fund) || excluded.has(fundKey(x.fund))) { weeded.push(`이름·날짜 불분명 또는 확인 후 제외\t${x.fund} / ${x.gps.join(',')} / ${x.date}`); continue; }
  const when = statedTime(x.stageQuote ?? '', x.fund, x.date);
  const old = everyName.get(fundKey(x.fund));
  if (when === 'OLD' || (when && gap(when, NEWS_TO) > 30 * 30.5) || old) { weeded.push(`예전 펀드\t${x.fund} / ${x.gps.join(',')} / ${x.date} / ${old ?? when}`); continue; }
  const formed = when ?? x.date;
  const gp = new Set(x.gps.map(houseKey));
  // 등록부 기준일 전에 나온 벤처투자조합이면 공시에 있어야 한다. 비슷한 시기 같은 하우스 조합이 있으면 이름만 다르게 적힌 것일 수 있어 새로 만들지 않는다.
  if (unsure.has(fundKey(x.fund))) continue;
  const twin = !x.distinct && vehicleOf(x) !== 'NEWTECH' && formed < regAsOf ? funds.find((f, i) => f.origins[0] === 'REGISTRY' && [...(houses[i] ?? [])].some(g => gp.has(g)) && Math.abs(gap(f.formed, formed)) <= 180 && (x.sizeEok == null || f.sizeEok == null || Math.abs(f.sizeEok - x.sizeEok) <= x.sizeEok * 0.1)) : undefined;
  if (twin) { unsure.add(fundKey(x.fund)); dropped.push(`${x.fund} / ${x.gps.join(',')} / ${x.sizeEok ?? '-'}억 / ${x.date}\t? ${twin.name} / ${twin.sizeEok}억 / ${twin.formed}`); continue; }
  const f = base({ id: idOf('n', x.fund), name: x.fund, gps: x.gps, vehicle: vehicleOf(x), formed, formedKind: when ? 'STATED' : 'REPORTED', sizeEok: x.sizeEok, origins: ['NEWS'] });
  attach(f, x); byKey.set(fundKey(f.name), funds.length); houses.push(gp); funds.push(f); created++;
}

// 다른 기사에서 신기술조합이라고 적은 것이면 종류를 채운다
for (const f of funds) if (f.vehicle === 'OTHER' && facts.some(x => x.fund && vehicleOf(x) === 'NEWTECH' && core(x.fund) === core(f.name) && x.gps.some(g => f.gps.map(houseKey).includes(houseKey(g))))) f.vehicle = 'NEWTECH';

// 선정 뒤 결성까지 끝난 것은 '결성 전' 목록에서 뺀다 — 같은 하우스가 1년 안에 비슷한 규모로 결성한 펀드가 있을 때
const closedNow = (p: RadarFund) => p.targetEok != null && funds.some(f => f.stage === 'CLOSED' && f.sizeEok != null && gap(p.formed, f.formed) >= -7 && gap(p.formed, f.formed) <= 365 && Math.abs(f.sizeEok - p.targetEok!) <= p.targetEok! * 0.1 && f.gps.some(g => p.gps.map(houseKey).includes(houseKey(g))));
const before = funds.length;
for (let i = funds.length - 1; i >= 0; i--) if (funds[i]!.stage === 'GP_SELECTED' && closedNow(funds[i]!)) { weeded.push(`결성까지 끝남\t${funds[i]!.name} / ${funds[i]!.targetEok}억`); funds.splice(i, 1); }
preClose -= before - funds.length;

// ④ 태그
for (const f of funds) {
  f.tags = mergeTags(readTags(f.purposes.map(p => p.quote).join('\n')), officialTags(f.officialLabels));
  f.nameTags = minusTags(readTags(f.name), f.tags);
  f.articles.sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''));
}
funds.sort((a, b) => b.formed.localeCompare(a.formed) || a.name.localeCompare(b.name));
writeFileSync(`${DIR}/funds.json`, JSON.stringify(funds).replace(/\},\{"id"/g, '},\n{"id"') + '\n');
// 이미 끝난 조합 이름 — 매일 추출기가 회고 기사에서 옛 펀드를 새 펀드로 잘못 읽을 때 걸러 내는 데 쓴다
const kept = new Set(funds.map(f => fundKey(f.name)));
writeFileSync(`${DIR}/ended.json`, JSON.stringify([...everyName.keys()].filter(k => !kept.has(k))) + '\n');
writeFileSync(`${DIR}/meta.json`, JSON.stringify({ registryAsOf: regAsOf, kvicAsOf, newsAsOf: facts.map(x => x.date).sort().pop() ?? null }, null, 2) + '\n');
console.log({ 전체: funds.length, 제외: skipped, 모태일치: kvicHit, 모태만: kvicNew, 기사일치: how, 기사로추가: created, 결성전: preClose, 애매해서뺌: dropped.length, 걸러냄: weeded.length, 주목적원문: funds.filter(f => f.purposes.length).length, 신기술: funds.filter(f => f.vehicle === 'NEWTECH').length });
if (process.argv.includes('--log')) writeFileSync(arg('log'), [...log, '--- 애매해서 뺀 것', ...dropped, '--- 걸러낸 것', ...weeded].join('\n'));
