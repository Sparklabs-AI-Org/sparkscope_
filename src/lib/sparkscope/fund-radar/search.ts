// 조건(분야·단계·지역·라운드 금액)에 맞는 펀드 고르기. 화면과 JSON API가 같은 규칙을 쓴다.
// 점수로 줄 세우지 않는다 — 왜 걸렸는지(원문/공시/이름)를 그대로 보여 주고 사람이 고른다.
import { houseKey } from './text';
import type { FundStageCode, RadarDeal, RadarRow } from './types';

export type Scope = 'recent' | 'ending' | 'ending18' | 'ending24' | 'all';
export const SCOPES: Scope[] = ['recent', 'ending', 'ending18', 'ending24', 'all'];
export type Sort = 'ending' | 'new' | 'size';
export interface RadarQuery {
  scope?: Scope; sort?: Sort;
  /** 기본은 결성 완료만. 결성 전 단계는 이 값을 줄 때만 나온다(화면에서는 쓰지 않는다) */
  fundStage?: FundStageCode;
  sector?: string; stage?: string; region?: string;
  roundEok?: number | null;
  q?: string;
  vehicle?: 'VC' | 'NEWTECH' | 'OTHER';
  /** 주목적을 아는 펀드만(기사 원문 또는 출자 공고). 운용사가 정하는 분야는 뺀다 */
  purposeOnly?: boolean;
  /** 사람이 X로 뺀 펀드도 보기 */
  includeHidden?: boolean;
}
/**
 * SOURCE 기사 원문·공시 / CALL 출자 공고의 분야별 주목적 / NAME 펀드 이름 /
 * OPEN 주목적은 아는데 그 조건이 적혀 있지 않음(공고에 제한이 없거나, 기사 문장이 말하지 않음) / UNKNOWN 주목적을 모름.
 * 조건이 여럿이면 가장 약한 근거를 따른다.
 */
export type MatchBasis = 'SOURCE' | 'CALL' | 'NAME' | 'OPEN' | 'UNKNOWN';
const RANK: Record<MatchBasis, number> = { SOURCE: 0, CALL: 1, NAME: 2, OPEN: 3, UNKNOWN: 4 };
/** why는 근거를 찾은 조건, unstated는 주목적 문장·공고에 적혀 있지 않은 조건 */
export interface RadarHit { row: RadarRow; basis: MatchBasis; why: string[]; unstated: string[]; roundShare: number | null }

/** 결성 후 이 개월 수까지가 기본 범위 — 벤처1본부가 정한 "약 2년 반" */
export const RECENT_MONTHS = 30;
/** 투자기간 종료(추정)까지 이 개월 수 이하면 '소진 임박' */
export const ENDING_MONTHS = 12;
/** 투자기간 종료(추정)까지 남은 개월 수로 보는 범위 — 1년, 1년 반, 2년 안에 끝나는 펀드. 뒤 범위가 앞 범위를 포함한다 */
export const ENDING_WITHIN: Partial<Record<Scope, number>> = { ending: ENDING_MONTHS, ending18: 18, ending24: 24 };

export function inScope(r: RadarRow, scope: Scope): boolean {
  const within = ENDING_WITHIN[scope];
  if (within) return r.monthsLeftEst != null && r.monthsLeftEst >= 0 && r.monthsLeftEst < within;
  if (scope === 'recent') return r.ageMonths < RECENT_MONTHS;
  return r.ageMonths < RECENT_MONTHS || (r.monthsLeftEst != null && r.monthsLeftEst >= 0);
}

export function searchRadar(rows: RadarRow[], query: RadarQuery): RadarHit[] {
  const { scope = 'recent', sector, stage, region, roundEok, vehicle } = query;
  const sort = query.sort ?? (ENDING_WITHIN[scope] ? 'ending' : 'new'); // 새 펀드일수록 남은 돈이 많고, 소진 임박 보기는 먼저 끝나는 순
  const needle = (query.q ?? '').toLowerCase().replace(/\s+/g, '');
  const wants = ([['sectors', sector], ['stages', stage], ['regions', region]] as const).filter(([, v]) => !!v) as ['sectors' | 'stages' | 'regions', string][];
  const hits: RadarHit[] = [];
  for (const r of rows) {
    if (r.stage !== (query.fundStage ?? 'CLOSED')) continue;
    if (r.hiddenBy && !query.includeHidden) continue;
    if (r.stage === 'CLOSED' ? !inScope(r, scope) : r.ageMonths >= 12) continue;
    if (vehicle && r.vehicle !== vehicle) continue;
    const call = r.callPurpose && !r.callPurpose.open ? r.callPurpose : null;
    if (query.purposeOnly && r.purposes.length === 0 && !call) continue;
    if (needle) {
      const hay = [r.name, ...r.gps, ...r.managers.map(m => m.name), ...r.lps.map(l => `${l.name}${l.program ?? ''}`), ...r.purposes.map(p => p.quote), r.callPurpose?.quote ?? '', ...r.officialLabels].join(' ').toLowerCase().replace(/\s+/g, '');
      if (!hay.includes(needle)) continue;
    }
    let basis = 'SOURCE' as MatchBasis, ok = true;
    const why: string[] = [], unstated: string[] = [];
    const weaker = (b: MatchBasis) => { if (RANK[b] > RANK[basis]) basis = b; };
    for (const [k, v] of wants) {
      if (r.tags[k].includes(v)) why.push(v);
      else if (call?.tags[k].includes(v)) { why.push(v); weaker('CALL'); }
      else if (r.nameTags[k].includes(v)) { why.push(v); weaker('NAME'); }
      // 이 조건에 대해 아무 말이 없으면 "안 맞는다"고 말할 수 없다. 주목적을 알면 '적혀 있지 않음', 모르면 맨 뒤 '확인 필요'.
      // 기사 문장은 단계·지역을 따로 적지 않는 일이 많아, 말이 없다고 빼면 분야가 맞는 펀드까지 사라진다.
      else if (r.tags[k].length === 0 && r.nameTags[k].length === 0 && !call?.tags[k].length) { unstated.push(v); weaker(call || r.purposes.length ? 'OPEN' : 'UNKNOWN'); }
      else { ok = false; break; }
    }
    if (!ok) continue;
    if (wants.length && basis === 'UNKNOWN' && why.length === 0 && r.sizeEok == null) continue;
    const roundShare = roundEok && r.sizeEok ? roundEok / r.sizeEok : null;
    // 라운드 금액이 펀드 전체보다 크면 이 펀드가 이끌 수 없다고 보고 뺀다. 규모를 모르면 남긴다.
    if (roundShare != null && roundShare > 1) continue;
    hits.push({ row: r, basis, why, unstated, roundShare });
  }
  const end = (h: RadarHit) => (h.row.monthsLeftEst != null && h.row.monthsLeftEst >= 0 ? h.row.investEndEst! : '9999');
  return hits.sort((a, b) =>
    (wants.length ? RANK[a.basis] - RANK[b.basis] || b.why.length - a.why.length : 0) // 같은 묶음 안에서는 근거를 찾은 조건이 많은 펀드부터
    || (sort === 'size' ? (b.row.sizeEok ?? 0) - (a.row.sizeEok ?? 0) : sort === 'new' ? b.row.formed.localeCompare(a.row.formed) : end(a).localeCompare(end(b)))
    || b.row.formed.localeCompare(a.row.formed));
}

export interface WeekNews { newFunds: RadarRow[]; enteredEnding: RadarRow[] }
/** 최근 7일 안에 결성(보도)됐거나, 투자기간 종료(추정)가 12개월 안으로 들어온 펀드 */
export function weekNews(rows: RadarRow[], today: string, days = 7): WeekNews {
  const back = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);
  const from = back(today, days);
  const live = rows.filter(r => r.stage === 'CLOSED' && !r.hiddenBy);
  const enterDay = (end: string) => { const d = new Date(`${end}T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() - ENDING_MONTHS); return d.toISOString().slice(0, 10); };
  return {
    newFunds: live.filter(r => r.formed > from && r.formed <= today).sort((a, b) => b.formed.localeCompare(a.formed)),
    enteredEnding: live.filter(r => r.investEndEst && enterDay(r.investEndEst) > from && enterDay(r.investEndEst) <= today).sort((a, b) => a.investEndEst!.localeCompare(b.investEndEst!)),
  };
}

/** 이 펀드의 GP가 참여한 딜(펀드 단위가 아니라 하우스 단위다 — 어느 조합 돈인지는 기사에 거의 안 나온다) */
export function dealsOf(gps: string[], deals: RadarDeal[]): RadarDeal[] {
  const want = new Set(gps.map(houseKey));
  return deals.filter(d => d.investors.some(i => want.has(houseKey(i))));
}
