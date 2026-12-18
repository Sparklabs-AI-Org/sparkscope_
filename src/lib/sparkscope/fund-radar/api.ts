// 펀드 레이더 JSON API의 본체 — 사내 로그인용(/api/fund-radar)과 키 방식(/api/partner/fund-radar)이 같은 응답을 쓴다.
// 응답 칸 순서는 받는 쪽(벤처본부 도구)이 정한 우선순위를 따른다: 주목적 원문 → LP·출자사업 → 단계 → 딜.
import { NextResponse } from 'next/server';
import { getFundRadar, getRadarDeals } from './load';
import { dealsOf, SCOPES, searchRadar, weekNews, type RadarHit, type RadarQuery, type Scope, type Sort } from './search';
import { FUND_STAGES, fundKey, REGIONS, SECTORS } from './text';
import type { RadarDeal, RadarRow } from './types';

const oneOf = <T extends string>(v: string | null, xs: readonly T[]): T | undefined => (xs as readonly string[]).includes(v ?? '') ? (v as T) : undefined;

function fundJson(r: RadarRow, deals: RadarDeal[], hit?: RadarHit) {
  return {
    id: r.id,
    name: r.name,
    nameKey: fundKey(r.name),
    purposes: r.purposes,
    /** 출자 공고의 분야별 주목적(issuer가 낸 공고) — 이 펀드만의 문장이 아니다 */
    callPurpose: r.callPurpose,
    tags: r.tags,
    tagsFromNameOnly: r.nameTags,
    officialLabels: r.officialLabels,
    lps: r.lps,
    stage: r.stage,
    formed: { date: r.formed, kind: r.formedKind },
    gps: r.gps,
    managers: r.managers,
    vehicle: r.vehicle,
    sizeEok: r.sizeEok,
    targetEok: r.targetEok ?? null,
    maturity: r.maturity,
    investEnd: r.investEndEst ? { date: r.investEndEst, monthsLeft: r.monthsLeftEst, basis: r.investEndBasis, estimated: r.investEndBasis !== 'ARTICLE', evidence: r.investPeriod?.src ?? null } : null,
    /** 실제 잔여액은 공개 자료에 없다 */
    remainingEok: null,
    gpRecentDeals: dealsOf(r.gps, deals).slice(0, 20),
    sources: r.sources, articles: r.articles, origins: r.origins,
    feedback: r.feedback, hiddenBy: r.hiddenBy,
    ...(hit ? { match: { basis: hit.basis, why: hit.why, notStated: hit.unstated, roundShareOfFund: hit.roundShare } } : {}),
  };
}

export async function fundRadarResponse(url: URL): Promise<NextResponse> {
  const p = url.searchParams;
  const bad = (m: string) => NextResponse.json({ error: m, sectors: SECTORS.map(x => x[0]), stages: FUND_STAGES.map(x => x[0]), regions: REGIONS.map(x => x[0]) }, { status: 400 });
  const pick = (k: string, d: [string, RegExp][]) => { const v = p.get(k); return v ? d.find(([n, re]) => n === v || (v.length >= 2 && n.startsWith(v)) || re.test(v))?.[0] ?? null : undefined; };
  const sector = pick('sector', SECTORS), stage = pick('stage', FUND_STAGES), region = pick('region', REGIONS);
  if (sector === null) return bad('sector를 알 수 없습니다.');
  if (stage === null) return bad('stage를 알 수 없습니다.');
  if (region === null) return bad('region을 알 수 없습니다.');
  const round = p.get('roundEok');
  if (round != null && !(Number(round) > 0)) return bad('roundEok는 0보다 큰 숫자(억 원)여야 합니다.');

  const [radar, deals] = await Promise.all([getFundRadar(null), getRadarDeals()]);
  const head = { today: radar.today, meta: radar.meta, note: 'investEnd는 estimated=true이면 만기일에서 역산한 추정입니다. formed.kind가 REPORTED이면 결성일이 아니라 보도일입니다. callPurpose는 출자기관(issuer) 공고의 분야별 주목적이며(call.outlet이 있으면 공고 원문 대신 보도로 확인한 것) 이 펀드만의 원문이 아닙니다(purposes가 원문).' };

  const name = p.get('name');
  if (name) {
    const r = radar.rows.find(x => fundKey(x.name) === fundKey(name));
    return r ? NextResponse.json({ ...head, fund: fundJson(r, deals) }) : NextResponse.json({ ...head, error: '그 이름의 조합이 없습니다.' }, { status: 404 });
  }
  if (p.get('view') === 'news') {
    const n = weekNews(radar.rows, radar.today, Math.min(31, Math.max(1, Number(p.get('days')) || 7)));
    return NextResponse.json({ ...head, newFunds: n.newFunds.map(r => fundJson(r, deals)), enteredEnding: n.enteredEnding.map(r => fundJson(r, deals)) });
  }
  const q: RadarQuery = {
    fundStage: oneOf(p.get('fundStage'), ['CLOSED', 'GP_SELECTED', 'ANNOUNCED'] as const), sector, stage, region, roundEok: round ? Number(round) : null, q: p.get('q') ?? undefined,
    scope: oneOf<Scope>(p.get('scope'), SCOPES), sort: oneOf<Sort>(p.get('sort'), ['ending', 'new', 'size']),
    vehicle: oneOf(p.get('vehicle'), ['VC', 'NEWTECH', 'OTHER'] as const), purposeOnly: p.get('purposeOnly') === '1',
  };
  const hits = searchRadar(radar.rows, q);
  const offset = Math.max(0, Number(p.get('offset')) || 0), limit = Math.min(200, Math.max(1, Number(p.get('limit')) || 50));
  return NextResponse.json({ ...head, query: q, total: hits.length, offset, limit, funds: hits.slice(offset, offset + limit).map(h => fundJson(h.row, deals, h)) });
}
