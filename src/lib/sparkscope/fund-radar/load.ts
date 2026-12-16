// 펀드 레이더 자료 모으기 — 서버 전용.
//   ① data/fund-radar/*.json : 공시 등록부 + 모태 자조합 + 기사 원문에서 만든 기준 자료(scripts/fund-radar/build.ts)
//   ② Fund·Deal 표            : 매일 07:30 추출기가 쌓는 새 소식 → 손대지 않아도 최신이 된다
//   ③ shared_ro.external_funds: 이준행 매니저가 반기마다 옮기는 DIVA 조합 현황(있을 때만)
// ②③을 못 읽어도 ①만으로 화면은 뜬다. 못 읽은 출처는 meta.unavailable에 적어 화면에 보인다.
import { prisma } from '@/lib/prisma';
import fundsJson from '../../../../data/fund-radar/funds.json';
import dealsJson from '../../../../data/fund-radar/deals.json';
import endedJson from '../../../../data/fund-radar/ended.json';
import metaJson from '../../../../data/fund-radar/meta.json';
import callsJson from '../../../../data/fund-radar/kvic-calls.json';
import otherCallsJson from '../../../../data/fund-radar/other-calls.json';
import { getInvestingExternalFunds, isFundDbConfigured } from '../fund-db';
import { getFundKindOverrides, inferFundKind } from '../fund-kind';
import { investEndDate, monthsBetween } from '../fund-invest-period';
import { isGenericName } from '../fund-stats';
import { effectOf, readFeedback } from './feedback';
import { emptyTags, fundKey, houseKey, isMotherFund, mergeTags, minusTags, MOTHER_FUND_NAME, notYetFormed, officialTags, readTags, sizeInQuotes, spellKey, statedTime } from './text';
import type { CallPurpose, Evidence, NoticeRef, RadarDeal, RadarFeedback, RadarFund, RadarMeta, RadarRow } from './types';

const SNAPSHOT = fundsJson as unknown as RadarFund[];
const SNAPSHOT_DEALS = dealsJson as unknown as RadarDeal[];
const ENDED = new Set(endedJson as string[]);
type CallFile = { calls: Record<string, Omit<CallPurpose, 'result' | 'matchedBy' | 'issuer'> & { issuer?: string }>; funds: Record<string, { call: string; by: string[]; result: NoticeRef }> };
/** 한국벤처투자 공고가 먼저다 — 그 밖의 출자기관은 여기에 없는 펀드만 채운다 */
const CALL_FILES = [callsJson, otherCallsJson] as unknown as CallFile[];
const DAY = 86_400_000;
const kstDay = (d: Date) => new Date(d.getTime() + 9 * 3600e3).toISOString().slice(0, 10);
const uniqBy = <T,>(xs: T[], k: (x: T) => string) => { const s = new Set<string>(); return xs.filter(x => !s.has(k(x)) && !!s.add(k(x))); };

const nameText = (f: RadarFund) => f.name;
/** 원문·공시에서 읽은 태그와, 이름에서만 짐작한 태그를 나눠 다시 계산한다 */
function retag(f: RadarFund): RadarFund {
  const src = mergeTags(readTags(f.purposes.map(p => p.quote).join('\n')), officialTags(f.officialLabels));
  return { ...f, tags: src, nameTags: minusTags(readTags(nameText(f)), src) };
}
function mergeInto(a: RadarFund, b: RadarFund): RadarFund {
  const closed = a.stage === 'CLOSED' ? a : b.stage === 'CLOSED' ? b : a; // 어느 한쪽이라도 결성 완료면 그쪽 날짜·단계를 쓴다
  return retag({
    ...a,
    stage: closed.stage, formed: closed.formed, formedKind: closed.formedKind,
    maturity: a.maturity ?? b.maturity,
    sizeEok: a.sizeEok ?? b.sizeEok,
    investPeriod: a.investPeriod ?? b.investPeriod,
    managers: uniqBy([...a.managers, ...b.managers], m => m.name),
    lps: uniqBy([...a.lps, ...b.lps], l => houseKey(l.name)),
    purposes: uniqBy([...a.purposes, ...b.purposes], p => fundKey(p.quote)),
    officialLabels: [...new Set([...a.officialLabels, ...b.officialLabels])],
    origins: [...new Set([...a.origins, ...b.origins])],
    sources: uniqBy([...a.sources, ...b.sources], s => s.label),
    articles: uniqBy([...a.articles, ...b.articles], x => x.url),
    aliasIds: [...new Set([...(a.aliasIds ?? []), ...(b.aliasIds ?? []), b.id])],
  });
}

/**
 * 같은 펀드인가. 정식 명칭이 같으면 같다. 기사에는 명칭이 줄어 나오므로
 * 같은 하우스 + 규모 ±2% + 결성·보도 시점 5개월 이내인 조합이 딱 하나일 때도 같은 것으로 본다.
 */
function findSame(pool: RadarFund[], byKey: Map<string, number>, f: RadarFund): number {
  const hit = byKey.get(spellKey(f.name));
  if (hit != null) return hit;
  if (f.stage !== 'CLOSED' || f.sizeEok == null || f.gps.length === 0) return -1;
  const gps = new Set(f.gps.map(houseKey));
  const c: number[] = [];
  pool.forEach((p, i) => {
    if (p.sizeEok == null || Math.abs(p.sizeEok - f.sizeEok!) > f.sizeEok! * 0.02) return;
    if (!p.gps.some(g => gps.has(houseKey(g)))) return;
    if (Math.abs(Date.parse(p.formed) - Date.parse(f.formed)) > 150 * DAY) return;
    c.push(i);
  });
  return c.length === 1 ? c[0]! : -1;
}

type FundExtra = { purposeQuotes?: unknown; managers?: unknown; vehicle?: unknown; investPeriodYears?: unknown; investPeriodQuote?: unknown };

/** 매일 추출기가 쌓은 자펀드(단계는 stage에). 못 읽으면 null. */
async function dailyFunds(since: Date): Promise<RadarFund[] | null> {
  try {
    const [rows, kinds] = await Promise.all([
      prisma.fund.findMany({
        where: { reviewStatus: { not: 'REJECTED' }, OR: [{ closedAt: { gte: since } }, { announcedAt: { gte: since } }] },
        include: {
          gps: { include: { investor: { select: { name: true } } } },
          lps: { include: { investor: { select: { name: true } } } },
          sources: { include: { article: { select: { title: true, link: true, source: true, pubDate: true } } } },
        },
      }),
      getFundKindOverrides(),
    ]);
    const out: RadarFund[] = [];
    for (const r of rows) {
      const gps = r.gps.map(g => g.investor.name);
      // 사업명만 있는 펀드는 대시보드와 같이 "GP · 사업명"으로 적는다 — 사업명만 쓰면 모펀드처럼 보이고, 같은 사업의 다른 펀드와 합쳐진다.
      const name = r.fundName ?? (r.programName && gps.length ? `${gps.join('·')} · ${r.programName}` : null);
      const when = r.closedAt ?? r.announcedAt;
      if (!name || !when || gps.length === 0) continue;
      const kind = kinds.get(r.id) ?? inferFundKind({ fundName: r.fundName, programName: r.programName, stage: r.stage, gps });
      if (ENDED.has(fundKey(name))) continue; // 회고 기사에 나온, 이미 투자기간이 끝난 조합
      if (kind !== 'CHILD' || MOTHER_FUND_NAME.test(r.fundName ?? '') || (!r.fundName && /모펀드$/.test((r.programName ?? '').trim()))) continue;
      const purposes: Evidence[] = [], articles: Evidence[] = [], managers: RadarFund['managers'] = [];
      let vehicle: RadarFund['vehicle'] = 'OTHER', investPeriod: RadarFund['investPeriod'] = null;
      for (const s of r.sources) {
        const ev = (quote: string): Evidence => ({ quote, url: s.article.link, outlet: s.article.source, date: kstDay(s.article.pubDate), title: s.article.title });
        if (s.evidence) articles.push(ev(s.evidence));
        // deal-extract.ts가 저장 전에 원문과 글자 대조를 마친 값들이다.
        const x = ((s.extracted as { fund?: FundExtra } | null)?.fund ?? {}) as FundExtra;
        if (Array.isArray(x.purposeQuotes)) for (const q of x.purposeQuotes) if (typeof q === 'string') purposes.push(ev(q));
        if (Array.isArray(x.managers)) for (const m of x.managers) if (typeof m === 'string') managers.push({ name: m, src: ev(s.evidence ?? m) });
        if (x.vehicle === 'NEWTECH' || x.vehicle === 'VC') vehicle = x.vehicle;
        if (typeof x.investPeriodYears === 'number' && typeof x.investPeriodQuote === 'string') investPeriod = { years: x.investPeriodYears, src: ev(x.investPeriodQuote) };
      }
      const src0 = articles[0];
      // 추출기가 "연내 결성한다"를 결성 완료로 저장한 적이 있다. 근거 문장이 모두 결성 전이라고 말하면 결성 완료로 보지 않는다.
      const quotes = articles.map(a => a.quote);
      const stage: RadarFund['stage'] = r.stage === 'CLOSED' && quotes.length > 0 && quotes.every(notYetFormed) ? 'GP_SELECTED' : (r.stage as RadarFund['stage']);
      // 추출기는 보도일을 결성일로 저장한다. 근거 문장에 예전 시기가 적혀 있으면 그쪽을 따른다.
      const said = stage === 'CLOSED' && src0?.date ? statedTime(src0.quote, name, src0.date) : null;
      if (said === 'OLD') continue;
      // 근거 문장에 금액이 있는데 저장된 규모와 맞는 것이 없으면(예: 101억을 1,011억으로) 규모를 비운다.
      const eok = (v: bigint | null) => { const n = v != null ? Math.round(Number(v) / 1e7) / 10 : null; return n != null && sizeInQuotes(quotes, n) === false ? null : n; };
      out.push(retag({
        id: `d_${r.id}`, name, gps, vehicle, stage,
        formed: said ?? kstDay(when), formedKind: said ? 'STATED' : 'REPORTED', maturity: null,
        sizeEok: stage === 'CLOSED' ? eok(r.closedSizeKrw) : null, targetEok: stage === 'CLOSED' ? null : eok(r.targetSizeKrw ?? r.closedSizeKrw), investPeriod, managers,
        lps: src0 ? r.lps.filter(l => !isGenericName(l.investor.name)).map(l => ({ name: l.investor.name, program: r.programName, src: src0 })) : [],
        purposes: uniqBy(purposes, p => p.quote), tags: emptyTags(), nameTags: emptyTags(), officialLabels: [],
        origins: ['DAILY'], sources: [], articles,
      }));
    }
    return out;
  } catch (e) {
    console.error('[fund-radar] 매일 추출 펀드 조회 실패', (e as Error).message);
    return null;
  }
}

async function slabFunds(today: Date): Promise<{ funds: RadarFund[]; asOf: string | null } | null> {
  const list = await getInvestingExternalFunds(today);
  if (!list) return null;
  return {
    asOf: list.asOf,
    funds: list.rows.filter(r => !isMotherFund(r.name, r.gp ? [r.gp] : [], r.purpose ? [r.purpose] : [])).map(r => retag({
      id: `s_${fundKey(r.name)}`, name: r.name.replace(/\s*\*+$/, ''), gps: r.gp ? [r.gp] : [], vehicle: 'VC', stage: 'CLOSED',
      formed: r.formed, formedKind: 'FORMED', maturity: r.maturity, sizeEok: r.aumEok, investPeriod: null,
      managers: [], lps: [], purposes: [], tags: emptyTags(), nameTags: emptyTags(),
      officialLabels: [r.purpose, ...r.sectors].filter((x): x is string => !!x && x !== '해당없음'),
      origins: ['SLAB'], sources: [{ label: 'DIVA 조합 현황(이준행 매니저 정리)', url: null, asOf: list.asOf }], articles: [],
    })),
  };
}

/** 선정 결과로 찾은 출자 분야. 조합 정식 명칭으로만 찾는다 */
function callOf(f: RadarFund): CallPurpose | null {
  for (const file of CALL_FILES) {
    const hit = file.funds[fundKey(f.name)], call = hit && file.calls[hit.call];
    if (call) return { ...call, issuer: call.issuer ?? '한국벤처투자', result: hit.result, matchedBy: hit.by };
  }
  return null;
}
/** 출자사업명이 빈 칸이면 선정 결과로 채운다. 지역 모펀드 등 모태 자조합 목록에 없는 것은 출자자를 단정하지 않고 사업명만 적는다 */
function withProgram(lps: RadarFund['lps'], c: CallPurpose): RadarFund['lps'] {
  // 다른 출자기관은 분야 이름에 사업명이 들어 있고, 선정 결과 제목이 기사 제목일 수도 있다
  const program = c.issuer !== '한국벤처투자' ? `${c.issuer} · ${c.field}` : `${c.result.title.replace(/\s*선정\s*결과.*$/, '')} · ${c.field}`;
  const src = { label: c.result.outlet ?? `${c.issuer} 선정 결과`, url: c.result.url, asOf: c.result.date };
  if (c.issuer !== '한국벤처투자') return lps.some(l => l.program) ? lps : [...lps, { name: '출자사업 선정', program, src }];
  const i = lps.findIndex(l => /모태\s*펀드|한국벤처투자/.test(l.name));
  if (i < 0) return lps.some(l => l.name === '출자사업 선정') ? lps : [...lps, { name: '출자사업 선정', program, src }];
  return lps[i]!.program ? lps : lps.map((l, j) => (j === i ? { ...l, program, src } : l));
}

/** 오늘 기준 계산값과 O/X를 얹는다 */
export function toRow(f0: RadarFund, today: string, fb: RadarFeedback[]): RadarRow {
  const ids = new Set([f0.id, ...(f0.aliasIds ?? [])]);
  const eff = effectOf(fb.filter(x => ids.has(x.fundId)));
  const callPurpose = eff.dropPurpose ? null : callOf(f0);
  const f = eff.dropPurpose ? retag({ ...f0, purposes: [] }) : callPurpose ? { ...f0, lps: withProgram(f0.lps, callPurpose) } : f0;
  let end: string | null = null, basis: RadarRow['investEndBasis'] = null;
  if (f.investPeriod) {
    const d = new Date(`${f.formed}T00:00:00Z`);
    d.setUTCMonth(d.getUTCMonth() + Math.round(f.investPeriod.years * 12));
    end = d.toISOString().slice(0, 10); basis = 'ARTICLE';
  } else {
    end = investEndDate(f.formed, f.maturity);
    if (end) basis = 'FORMULA';
  }
  return {
    ...f, callPurpose, investEndEst: end, investEndBasis: basis, monthsLeftEst: end ? monthsBetween(today, end) : null,
    ageMonths: monthsBetween(f.formed, today), hiddenBy: eff.hiddenBy, feedback: { o: eff.o, x: eff.x, notes: eff.notes },
  };
}

export interface Radar { rows: RadarRow[]; meta: RadarMeta; today: string; feedbackReady: boolean; mine: Record<string, { verdict: 'O' | 'X'; reason: string | null; note: string | null }> }

export async function getFundRadar(email: string | null, now = new Date()): Promise<Radar> {
  const today = kstDay(now);
  const [daily, slab, fb] = await Promise.all([dailyFunds(new Date(now.getTime() - 5 * 365 * DAY)), slabFunds(now), readFeedback()]);
  const pool = SNAPSHOT.map(f => f);
  const byKey = new Map(pool.map((f, i) => [spellKey(f.name), i] as const));
  for (const f of [...(slab?.funds ?? []), ...(daily ?? [])]) {
    const i = findSame(pool, byKey, f);
    if (i >= 0) pool[i] = mergeInto(pool[i]!, f);
    else { byKey.set(spellKey(f.name), pool.length); pool.push(f); }
  }
  const mine: Radar['mine'] = {};
  const own = (fb ?? []).filter(x => x.by === email);
  const rows = pool.map(f => {
    const ids = new Set([f.id, ...(f.aliasIds ?? [])]);
    const m = own.filter(x => ids.has(x.fundId)).pop();
    if (m) mine[f.id] = { verdict: m.verdict, reason: m.reason, note: m.note };
    return toRow(f, today, fb ?? []);
  });
  const unavailable: string[] = [];
  if (!daily) unavailable.push('매일 추출한 펀드 소식');
  if (!slab) unavailable.push(isFundDbConfigured() ? 'DIVA 조합 현황 DB(조회 실패)' : 'DIVA 조합 현황 DB(연결 안 됨)');
  if (!fb) unavailable.push('O/X 의견');
  return {
    rows, today, mine, feedbackReady: !!fb,
    meta: {
      ...(metaJson as { registryAsOf: string; kvicAsOf: string; newsAsOf: string | null }),
      slabAsOf: slab?.asOf ?? null, dailyAsOf: daily?.length ? daily.map(f => f.formed).sort().pop()! : null, unavailable,
    },
  };
}

// ── GP의 최근 투자 ───────────────────────────────────────────────────────
/** 최근 18개월 딜. 같은 회사가 60일 안에 두 출처에 있으면 투자자가 더 많이 적힌 쪽을 남긴다. */
export async function getRadarDeals(now = new Date()): Promise<RadarDeal[]> {
  const since = new Date(now.getTime() - 548 * DAY);
  let daily: RadarDeal[] = [];
  try {
    const rows = await prisma.deal.findMany({
      where: { announcedAt: { gte: since }, reviewStatus: { not: 'REJECTED' }, investors: { some: {} } },
      include: {
        company: { select: { name: true } }, investors: { include: { investor: { select: { name: true } } } },
        sources: { include: { article: { select: { title: true, link: true, source: true, pubDate: true } } }, take: 1, orderBy: { createdAt: 'asc' } },
      },
    });
    daily = rows.filter(r => r.sources[0]).map(r => {
      const s = r.sources[0]!;
      return {
        company: r.company.name, round: r.round, amountText: r.amountText, date: kstDay(r.announcedAt), investors: r.investors.map(i => i.investor.name), origin: 'DAILY' as const,
        src: { quote: s.evidence ?? s.article.title, url: s.article.link, outlet: s.article.source, date: kstDay(s.article.pubDate), title: s.article.title },
      };
    });
  } catch (e) { console.error('[fund-radar] 딜 조회 실패', (e as Error).message); }
  const all = [...daily, ...SNAPSHOT_DEALS].filter(d => d.date >= kstDay(since)).sort((a, b) => b.investors.length - a.investors.length);
  const kept = new Map<string, RadarDeal[]>();
  for (const d of all) {
    const k = houseKey(d.company), list = kept.get(k) ?? [];
    if (list.some(x => Math.abs(Date.parse(x.date) - Date.parse(d.date)) <= 60 * DAY)) continue;
    list.push(d); kept.set(k, list);
  }
  return [...kept.values()].flat().sort((a, b) => b.date.localeCompare(a.date));
}
