// 메인 대시보드 — 기간 선택(달력) 기반. KPI/차트/위기감지/급증/스크랩 지표.
import Link from 'next/link';
import { Suspense } from 'react';
import { getLocale, getT } from '@/lib/i18n/server';
import { ensureArticleEnDeep, ensureArticleKoDeep } from '@/lib/sparkscope/translate-content';
import { articleTitle } from '@/lib/sparkscope/article-title';
import { CuratedFeed, IndustryCuratedList } from '@/components/CuratedFeed';
import { FundAnalysis } from '@/components/FundAnalysis';
import { getFundStats } from '@/lib/sparkscope/fund-stats';
import { getFundFeedback } from '@/lib/sparkscope/fund-kind';
import { DealAnalysis } from '@/components/DealAnalysis';
import { getDealStats } from '@/lib/sparkscope/deal-stats';
import { getMatchStats } from '@/lib/sparkscope/match-stats';
import { MatchAnalysis } from '@/components/MatchAnalysis';
import { DealInsightPanel, type FundFit } from '@/components/DealInsightPanel';
import { sectorOf } from '@/lib/sparkscope/deal-stats';
import { parseDrill } from '@/components/DrillPanel';
import type { DealFilter } from '@/lib/sparkscope/deal-links';
import { getDealInsight } from '@/lib/sparkscope/deal-insight';
import { cleanSnippet } from '@/lib/sparkscope/snippet';
import { FUND_SOURCE_KEYWORDS, MARKET_KEYWORD } from '@/lib/sparkscope/policy-classify';
import { prisma } from '@/lib/prisma';
import { ArticleListView } from '@/components/ArticleListView';
import { SignalBanner } from '@/components/SignalBanner';
import { FamilyNews } from '@/components/FamilyNews';
import { DashboardTutorial } from '@/components/DashboardTutorial';
import { SHOW_SUBSCRIPTION_UI } from '@/lib/sparkscope/digest';
import { PortfolioFilter } from '@/components/PortfolioFilter';
import { ToneBreakdown } from '@/components/ToneBreakdown';
import { CrisisPanel } from '@/components/CrisisPanel';
import { MediaPanel } from '@/components/MediaPanel';
import { DateRangePicker } from '@/components/DateRangePicker';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { OPEN_ACCESS } from '@/lib/flags';
import { canScrap as canScrapEmail } from '@/lib/scrap';
import { getSessionUser, canManage } from '@/lib/authz';
import { normalizeSource } from '@/lib/sparkscope/media';
import { matchesAsToken, isBlockedNoise, normalizeTitleKey } from '@/lib/sparkscope/relevance';
import { clusterArticles } from '@/lib/sparkscope/cluster';
import { NEGATIVE_KEYWORDS, INDUSTRY_TREND_KEYWORDS, PINNED_COMPETITORS, detectCrises, crisisFallbackCause, detectSpikes, type ArticleLite, type SpikeCard } from '@/lib/sparkscope/insights';
import { hasNegativeKeyword, hasCrisisKeyword } from '@/lib/sparkscope/keywords-data';
import { getPrecomputedCrisisCauses, getPrecomputedCompetitorInsights, getPrecomputedCategoryPulses, wasInsightsBatchFreshToday, type InsightSource } from '@/lib/sparkscope/dashboard-insights';
import { summarizeCrisisCause, summarizeCrisisOverview } from '@/lib/sparkscope/analyzer';
import { summarizeCompetitorTrend, summarizeOverallTrend, summarizeCategoryPulse } from '@/lib/sparkscope/competitor-insights';
import { CompetitorPanel, type CompetitorStatView } from '@/components/CompetitorPanel';
import { getCompetitorFundSummaries, getSparkLabsFundSummary, getInvestingExternalFunds } from '@/lib/sparkscope/fund-db';
import { safeArticleHref } from '@/lib/sparkscope/article-link';
import type { SparkLabsFundSummary, CompetitorFundSummary } from '@/lib/sparkscope/fund-db';
import { RISK_FLAGS } from '@/lib/sparkscope/risk-flags';
import { InterPanel } from '@/components/InterPanel';
import { PortfolioTopList } from '@/components/PortfolioTopList';
import { SynergyBoard, type SynergyRow } from '@/components/SynergyBoard';
import { businessContext } from '@/lib/sparkscope/synergy';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;
// DB(Supabase)가 서울(ap-northeast-2)에 있는데 이 함수가 기본 리전(iad1, 미국 동부)에서
// 실행되고 있어서 쿼리마다 태평양을 왕복하는 지연이 있었다(x-vercel-id: icn1::iad1::...로 확인).
// 함수 실행 리전을 서울(icn1)로 고정해 DB와 같은 리전에서 돌게 한다.
export const preferredRegion = 'icn1';

// 대시보드 섹션 탭 — 스크롤 대신 URL(?tab=)로 화면을 나눈다.
const TABS = [
  { id: 'sparklabs', label: '🏢 스파크랩' },
  { id: 'portfolio', label: '📊 포트폴리오사' },
  { id: 'competitor', label: '🏁 업계 모니터링' },
  { id: 'articles', label: '📋 최근 수집 기사' },
  { id: 'policy', label: '📑 정책·지원사업' },
  { id: 'fund', label: '💰 투자·펀드' },
  { id: 'synergy', label: '🤝 시너지' },
] as const;
export type TabId = (typeof TABS)[number]['id'];

function resolveTab(v?: string): TabId {
  return TABS.some(t => t.id === v) ? (v as TabId) : 'portfolio';
}

// 지역(한국/대만) — 지금은 나라가 분류명 안에 들어 있다.
// 2.3의 국가 필드 분리가 끝나면 REGION_CATEGORY 대신 country 조건으로 바뀐다.
export type PortfolioCategory = 'portfolio_company' | 'portfolio_company_tw' | 'portfolio_company_gv';
const REGIONS = [
  { id: 'kr', label: '한국', category: 'portfolio_company' },
  { id: 'tw', label: '대만', category: 'portfolio_company_tw' },
  // 글로벌벤처스는 나라가 아니라 펀드다 — 포트폴리오 54개사가 미국·영국·싱가포르 등
  // 10개국에 걸쳐 있어 국기를 붙일 수 없다. 1단 탭의 좌표계가 "국가"가 아니라
  // "지사"라서 같은 줄에 놓는다(감시대상 region도 'gv').
  { id: 'gv', label: '글로벌벤처스', category: 'portfolio_company_gv' },
] as const;
type RegionId = (typeof REGIONS)[number]['id'];
function resolveRegion(v?: string): RegionId {
  return REGIONS.some(r => r.id === v) ? (v as RegionId) : 'kr';
}
function categoryOfRegion(r: RegionId): PortfolioCategory {
  return (REGIONS.find(x => x.id === r)?.category ?? 'portfolio_company') as PortfolioCategory;
}

// ── 탭 계층: 국가(1단) × 관점(2단) ──────────────────────────────────────────
// 예전엔 네 탭이 한 줄에 평평하게 놓이고 한국/대만은 포트폴리오사 탭 안쪽 토글로만 있어서,
// 대만이 "국가"가 아니라 "포트폴리오 분류의 하위 옵션"처럼 읽혔다. 국가를 1단으로 올린다.
//
// 대만에 업계 모니터링 탭을 만들지 않는 이유: competitor(AC·VC)·industry_trend 감시대상이
// 아직 전부 한국 기준이라, 탭을 만들면 영구 0건 탭이 된다. 대만 AC·VC·매체를 등록한 뒤
// 여기에 'competitor'를 한 줄 추가하면 된다.
const REGION_LABEL: Record<RegionId, string> = {
  kr: '🇰🇷 스파크랩 한국',
  tw: '🇹🇼 스파크랩 대만',
  gv: '🌐 스파크랩 글로벌벤처스',
};
const REGION_VIEWS: Record<RegionId, readonly TabId[]> = {
  // 정책·지원사업은 국내 정부지원사업 큐레이션이라 한국 관점에만 둔다(대만·GV엔 해당 없음).
  // 2026-10-28 소윤: 스파크랩 → 포트폴리오사 → 정책·지원사업 → 업계 동향 → 투자·펀드 순.
  kr: ['sparklabs', 'portfolio', 'policy', 'competitor', 'fund'],
  tw: ['portfolio', 'sparklabs'],
  // 대만과 같은 이유로 업계 모니터링 탭을 만들지 않는다 — competitor 감시대상이
  // 전부 한국 AC·VC라 영구 0건 탭이 된다.
  gv: ['portfolio', 'sparklabs'],
};
// 지사별 자사 언급을 가려내는 감시 대상 이름 — sparklabs_self는 카테고리가 하나뿐이라
// 지사를 이 키로 가른다(taiwan-collect.ts의 TW_SELF_NAME과 반드시 같은 값이어야 한다).
const TW_SELF_KEYWORD = '스파크랩 타이완';
// 글로벌벤처스는 감시 대상이 두 개로 등록돼 있다('스파크랩 글로벌벤처스', '스파크랩 글로벌').
// 둘 다 englishName이 SparkLabs Global Ventures라 어느 쪽에 걸려도 GV 언급이다 —
// 하나만 쓰면 나머지에 걸린 기사가 GV 탭에서 빠지고 한국 탭에 남는다.
const GV_SELF_KEYWORDS = ['스파크랩 글로벌벤처스', '스파크랩 글로벌'];
// 한국 탭에서 빼야 하는 해외 지사 키워드 전체.
const OVERSEAS_SELF_KEYWORDS = [TW_SELF_KEYWORD, ...GV_SELF_KEYWORDS];
// 2단 탭 문구 — 같은 tab이라도 국가에 따라 라벨이 달라진다(예: '한국 업계 모니터링').
const VIEW_LABEL: Record<RegionId, Partial<Record<TabId, string>>> = {
  kr: {
    portfolio: '📊 포트폴리오사',
    sparklabs: '🏢 스파크랩 직접 언급',
    competitor: '🏁 업계 동향',
    policy: '📑 정책·지원사업',
    fund: '💰 투자·펀드',
  },
  tw: {
    portfolio: '📊 포트폴리오사',
    sparklabs: '🏢 스파크랩 직접 언급',
  },
  gv: {
    portfolio: '📊 포트폴리오사',
    sparklabs: '🏢 스파크랩 직접 언급',
  },
};
// 국가 계층 밖에 있는 탭 — 한국·대만·포폴사·AC·VC·업계동향이 전부 한 통에 들어간 원본
// 데이터 뷰라 "어느 나라의 어느 관점"이라는 좌표계에 속하지 않는다. 그래서 1단 탭과
// 나란히 두지 않고 오른쪽에 떼어 놓는다.
const DB_TAB: TabId = 'articles';
const DB_LABEL = '🗄️ 수집 기사 DB';
// 시너지도 국가 계층 밖이다 — 한국·대만 어느 쪽에도 속하지 않고 "두 나라를 잇는" 화면이라
// 1단(국가) 아래에 두면 어느 국가의 화면인지 물어보게 된다(2026-09-08 결정).
const SYNERGY_TAB: TabId = 'synergy';
const SYNERGY_LABEL = '🤝 한국 × 대만 시너지';
/** 국가 계층 밖 탭 — 1단 국가 탭과 나란히 두지 않고 오른쪽에 떼어 놓는다. */
const OUTSIDE_TABS: readonly TabId[] = [DB_TAB, SYNERGY_TAB];
function isOutside(t: TabId): boolean {
  return OUTSIDE_TABS.includes(t);
}
/** 그 국가에서 볼 수 있는 관점인지 — 대만에서 업계 모니터링 등으로 튀는 것을 막는다. */
function clampView(r: RegionId, t: TabId): TabId {
  return REGION_VIEWS[r].includes(t) ? t : REGION_VIEWS[r][0];
}

// Intra(내부 생태계) / Inter(해외 트렌드) 스코프 전환 — URL(?scope=)로 화면을 나눈다.
const SCOPES = [
  { id: 'intra', label: '🏠 Intra', desc: '내부 생태계 — 스파크랩 · 포트폴리오사 · 경쟁사' },
  { id: 'inter', label: '🔭 Inter', desc: '외부 시장 — 글로벌 트렌드 · 국가별 현황 · 포지셔닝 분석' },
] as const;
type ScopeId = (typeof SCOPES)[number]['id'];
function resolveScope(v?: string): ScopeId {
  return SCOPES.some(s => s.id === v) ? (v as ScopeId) : 'intra';
}

const MIN_DATE = '2023-11-01';
// 추이 차트 상위 N개사 — 색상으로 구분 가능한 최대치(가독성) 기준 6개.
const TREND_TOP_N = 6;
// 실시간 위기 감지: "급증" 판단 시간 창(일). 수집 주기(월·수·금)를 고려한 최근 3일.
const CRISIS_WINDOW_DAYS = 3;
// 위기 카드가 이 개수를 넘으면 개별 카드 대신 AI 종합요약 + "더보기"로 접어서 공간을 아낀다.
const CRISIS_SUMMARY_THRESHOLD = 2;

// getKstNow()가 반환하는 Date는 UTC 필드에 KST 벽시계를 담고 있으므로(아래 설명 참고),
// fmt()는 항상 UTC getter로 읽는다 — 로컬 getter를 쓰면 실행 환경 시스템 시간대에 따라 결과가 달라진다.
function fmt(d: Date) {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}
function isValidYmd(s?: string): s is string {
  return !!s && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s));
}
function clamp(s: string, lo: string, hi: string) {
  return s < lo ? lo : s > hi ? hi : s;
}
// KST(UTC+9, DST 없음) 계산 — 실행 환경의 시스템 시간대(TZ)와 무관하게 항상 같은 결과를 내야 한다.
// 기존엔 toLocaleString으로 KST 문자열을 만든 뒤 다시 Date로 파싱했는데, 이 재파싱이 시스템 TZ를
// 타서 로컬(KST로 설정된 PC)에서 서버(UTC)와 다른 값이 나왔다(2026-08-05, 로컬 대시보드 기사 수가
// 프로덕션과 안 맞던 원인). 실제 epoch에 9시간을 더한 뒤 UTC getter로만 읽는 방식으로 통일한다.
function getKstNow() {
  return new Date(Date.now() + 9 * 60 * 60 * 1000);
}

// defaultMonths: 기본 조회 기간(개월). 보통 3개월이지만, 기사 백필이 그만큼 안 된 화면은
// 더 짧게 준다 — 데이터 없는 구간까지 조회해놓고 "기사가 없다"고 보여주면 오해를 준다.
function resolveRange(searchParams: { from?: string; to?: string }, defaultMonths = 3, defaultDays?: number) {
  const todayStr = fmt(getKstNow());
  const def = getKstNow();
  // 기본 기간 (유의미한 흐름 파악). defaultDays가 있으면 그 일수(정책·투자 탭은 7일 — 매일 들어오는 소식이라).
  if (defaultDays) def.setUTCDate(def.getUTCDate() - defaultDays);  // DateRangePicker 7일 프리셋과 같은 계산(오늘-7)
  else def.setUTCMonth(def.getUTCMonth() - defaultMonths);
  let from = isValidYmd(searchParams.from) ? clamp(searchParams.from, MIN_DATE, todayStr) : fmt(def);
  let to = isValidYmd(searchParams.to) ? clamp(searchParams.to, MIN_DATE, todayStr) : todayStr;
  if (from > to) [from, to] = [to, from];

  // 라벨: 기본 기간이면 "최근 N개월", 아니면 "YYYY.M.D ~ YYYY.M.D"
  const isDefaultRange = to === todayStr && from === fmt(def);
  const pretty = (s: string) => { const [y, m, d] = s.split('-'); return `${y}.${Number(m)}.${Number(d)}`; };
  const label = isDefaultRange
    ? (defaultDays ? getT()('최근 {n}일', { n: defaultDays }) : getT()('최근 {n}개월', { n: defaultMonths }))
    : `${pretty(from)} ~ ${pretty(to)}`;
  return { from, to, label, isDefaultRange };
}

// "최근 수집 기사" 탭용 카테고리별 조회 — priorityScore 상위 N건만 뽑으면, 물량 많고 점수
// 분포가 넓은 카테고리(포트폴리오사 등)는 몇 주 전 고득점 기사가 자리를 계속 차지해 정작
// "최근" 기사가 캡 밖으로 밀려나는 문제가 있었다(2026-08-10, 실사용 확인 — 포트폴리오사 상위
// 150건의 날짜가 7/28까지 걸쳐있고 최근 3일 이내는 7건뿐이었음). guaranteeRecentDays를 주면
// 그 기간 내 기사는 점수 무관하게 전부 먼저 포함하고, 남는 자리만 그 밖 기간에서 점수 높은
// 순으로 채운다 — "최근"이라는 탭 이름에 맞게 최신 기사를 우선 보장한다.
// 기사 목록에 실제로 쓰는 컬럼만. 예전엔 select 없이 풀 로우를 읽어 ourTake·oneLiner·
// noiseReason처럼 화면에 안 나오는 컬럼까지 브라우저로 직렬화돼 넘어갔다(기사 DB 탭
// 응답 590KB 중 304KB가 그것이었다. 2026-10-06 실측).
// 컬럼을 여기서 빼면 기사 목록·피칭 카드에서 그 값이 사라지므로, 화면에서 안 쓰는 것이
// 확실할 때만 뺀다.
const LIST_SELECT = {
  id: true, title: true, titleEn: true, titleKo: true, link: true, source: true,
  pubDate: true, matchedKeyword: true, category: true, tone: true, riskFlag: true,
  importance: true, pitchScore: true, pitchTopic: true, pitchTopicEn: true,
  // ArticleListView가 '전체보기' 정렬에 쓴다 — 빼면 목록 순서가 조용히 달라진다.
  priorityScore: true, isScrapped: true, isNoise: true,
} as const;

async function fetchRecentTabArticles(
  where: Record<string, unknown>,
  category: string,
  take: number,
  now: Date,
  guaranteeRecentDays?: number,
) {
  if (!guaranteeRecentDays) {
    return prisma.article.findMany({ where: { ...where, category }, orderBy: [{ priorityScore: 'desc' }, { pubDate: 'desc' }], take, select: LIST_SELECT });
  }
  // 선택 기간 전체 건수가 take 이내면 굳이 recent/older로 쪼개지 않고 그냥 다 가져온다.
  // 예전엔 항상 쪼개서 recentSince 경계로 나눴는데, 그 경계 계산에 KST 보정용 now(실제
  // UTC epoch에 9시간을 더해 흉내낸 값)와 since/until(문자열을 그대로 new Date()한, 서버
  // 로컬 타임존 기준) 값을 섞어 비교하는 타임존 불일치가 있었다. 그 탓에 건수가 take보다
  // 훨씬 적은 주(포트폴리오 127건 < take 150)에도 특정 기사가 recentSince 경계에 걸려
  // recent·older 어느 쪽에도 안 담기고 통째로 빠지는 문제가 있었다(2026-08-12, 카알로스
  // 기사 누락으로 발견). 건수가 take를 넘는 경우(기본 3개월 보기처럼 넓은 기간)만 기존의
  // "최근 N일은 점수 무관 보장 + 나머지는 점수순" 방식을 쓴다.
  const total = await prisma.article.count({ where: { ...where, category } });
  if (total <= take) {
    return prisma.article.findMany({ where: { ...where, category }, orderBy: [{ pubDate: 'desc' }], select: LIST_SELECT });
  }
  const outerPubDate = (where as { pubDate?: { gte?: Date; lte?: Date } }).pubDate;
  const recentSince = new Date(now.getTime() - guaranteeRecentDays * 24 * 60 * 60 * 1000);
  const recentGte = outerPubDate?.gte && outerPubDate.gte > recentSince ? outerPubDate.gte : recentSince;
  const recent = await prisma.article.findMany({
    where: { ...where, category, pubDate: { gte: recentGte, lte: outerPubDate?.lte } },
    orderBy: [{ pubDate: 'desc' }],
    take,
    select: LIST_SELECT,
  });
  if (recent.length >= take) return recent;
  const olderLte = outerPubDate?.lte && outerPubDate.lte < recentSince ? outerPubDate.lte : recentSince;
  const older = await prisma.article.findMany({
    where: { ...where, category, pubDate: { gte: outerPubDate?.gte, lt: olderLte } },
    orderBy: [{ priorityScore: 'desc' }, { pubDate: 'desc' }],
    take: take - recent.length,
    select: LIST_SELECT,
  });
  return [...recent, ...older];
}

/**
 * 시너지 조합 조회 — SynergyPair를 읽어 화면용으로 만든다. LLM 호출 0회.
 *
 * 기본은 ACTIVE(Live) 회사만. Exit·중단 회사는 행사 초대 대상에서 보통 빼지만, Exit사는
 * 연사·멘토로 부르기 좋아서 토글로 켤 수 있게 한다(2026-09-08 결정).
 *
 * 회사 설명(notes)과 상태는 SynergyPair에 복제하지 않고 MonitoringTarget에서 그때그때
 * 조인한다 — 설명이 바뀌면 배치를 다시 돌리지 않아도 화면이 최신을 보여줘야 한다.
 */
async function loadSynergyRows(includeExit: boolean): Promise<SynergyRow[]> {
  const pairs = await prisma.synergyPair.findMany({
    where: { relation: { in: ['same', 'complement', 'chain'] } },
    orderBy: { similarity: 'desc' },
    take: 400,
  });
  if (pairs.length === 0) return [];

  const ids = [...new Set(pairs.flatMap(p => [p.krTargetId, p.twTargetId]))];
  const targets = await prisma.monitoringTarget.findMany({
    where: { id: { in: ids } },
    select: { id: true, name: true, notes: true, status: true, portfolioStatus: true },
  });
  const byId = new Map(targets.map(t => [t.id, t]));

  const rows: SynergyRow[] = [];
  for (const p of pairs) {
    const kr = byId.get(p.krTargetId);
    const tw = byId.get(p.twTargetId);
    if (!kr || !tw) continue; // 회사가 삭제됐으면 조합도 안 보여준다
    const live = (t: { status: string; portfolioStatus: string | null }) =>
      t.status === 'ACTIVE' && t.portfolioStatus !== 'Exit' && t.portfolioStatus !== 'Written-off';
    if (!includeExit && (!live(kr) || !live(tw))) continue;
    rows.push({
      id: p.id,
      krName: kr.name, krDesc: businessContext(kr.notes), krStatus: kr.portfolioStatus,
      twName: tw.name, twDesc: businessContext(tw.notes), twStatus: tw.portfolioStatus,
      sector: p.sector, similarity: p.similarity,
      relation: p.relation as SynergyRow['relation'],
      rationale: p.rationale, collabFormat: p.collabFormat, feedback: p.feedback,
    });
  }
  return rows;
}

async function loadDashboardData(
  from: string,
  to: string,
  company: string | undefined,
  isDefaultRange: boolean,
  // 어느 나라 포트폴리오를 볼 것인가. 지금은 나라가 분류명 안에 들어 있다
  // (portfolio_company / portfolio_company_tw) — 2.3의 "국가를 별도 필드로" 작업이
  // 끝나면 이 인자가 country 필드 조건으로 바뀐다.
  pfCategory: PortfolioCategory = 'portfolio_company',
  // 어느 나라의 자사 언급을 볼 것인가. 포트폴리오와 달리 sparklabs_self는 카테고리가
  // 하나뿐이어서, 감시 대상(matchedKeyword)으로 한국/대만을 가른다.
  region: RegionId = 'kr',
  // 지금 그릴 탭. 이 화면은 탭 하나만 보여주는데 예전엔 모든 탭의 데이터를 매 요청마다
  // 전부 읽었다(쿼리 30여 개). 탭마다 실제로 쓰는 것만 읽는다 — 화면 결과는 같다.
  tab: TabId = 'portfolio',
  // 포트폴리오사 공개 화면은 포트폴리오사 탭 아래에 수집 기사 DB를 바로 펼치므로,
  // 그 경우엔 portfolio 탭에서도 기사 목록이 필요하다.
  portfolioView = false,
) {
  // ── 이 탭이 실제로 쓰는 것만 읽는다 ─────────────────────────────────────
  // 여기 조건은 아래 JSX의 `{tab === ...}` 조건과 짝이다. 한쪽만 고치면 화면이 빈다.
  // 정책·지원사업은 회사 단위 지표(스파크랩 언급·포폴사 노출·피칭)와 무관한 주제 큐레이션이라
  // KPI 4칸과 급증 배너를 띄우지 않는다 — 다른 탭의 숫자가 그대로 얹혀 오해를 준다(2026-10-26 소윤 요청).
  const needKpi = tab !== 'competitor' && tab !== SYNERGY_TAB && tab !== 'policy' && tab !== 'fund';  // 상단 KPI 4칸
  const needSpikes = needKpi;                                        // 급증 배너
  const needArticles = tab === 'articles' || (tab === 'portfolio' && portfolioView);
  const needPortfolio = tab === 'portfolio';                         // 위기·TOP15·피칭·긍부정
  const needSparklabs = tab === 'sparklabs';                         // 매체 분포·톤·펀드
  const needCompetitor = tab === 'competitor';                       // 경쟁사 패널
  // AC·VC / 스타트업계 한 줄 — 수집 기사 DB 화면에서 뺐다(2026-11-26 소윤). 계산(LLM)도 하지 않는다.
  const needPulses = false;
  // 투자·펀드 탭은 기사 목록을 뺐으므로(2026-11-26) 정책·지원사업만 읽는다.
  const needPolicy = tab === 'policy';
  const EMPTY: never[] = [];
  // AI가 생성한 문장(위기 원인·경쟁사 트렌드)은 사전계산된 한국어를 저장해두므로,
  // EN 화면이면 그 문장의 영어판을 채워서 읽는다(DashboardInsight JSON 안에 캐시된다).
  const insightLocale = getLocale();
  const tr = getT();
  const since = new Date(`${from}T00:00:00`);
  const until = new Date(`${to}T23:59:59`);
  const where = { pubDate: { gte: since, lte: until }, isNoise: false };
  const portfolioWhere = { ...where, category: pfCategory };
  // 스파크랩 기사: 자체 카테고리 + 제목에 '스파크랩' 언급 (매체·톤 분석용).
  //
  // 지사별로 갈라야 한다 — sparklabs_self는 카테고리가 하나뿐이므로 감시 대상 이름으로 가른다.
  // 대만 탭은 '스파크랩 타이완', GV 탭은 GV 감시대상에 걸린 기사만, 한국 탭은 그 나머지만
  // 본다. 안 가르면 탭들이 같은 기사를 중복해서 세고, "대만 자사 언급"에 한국 기사가 뜬다.
  const sparklabsWhere =
    region === 'tw'
      ? { ...where, category: 'sparklabs_self' as string, matchedKeyword: TW_SELF_KEYWORD }
      : region === 'gv'
        ? { ...where, category: 'sparklabs_self' as string, matchedKeyword: { in: GV_SELF_KEYWORDS } }
        : {
            ...where,
            OR: [{ category: 'sparklabs_self' as string }, { title: { contains: '스파크랩' } }, { relatedCompanies: { contains: '스파크랩' } }],
            NOT: { matchedKeyword: { in: OVERSEAS_SELF_KEYWORDS } },
          };
  // 그 지사 탭에서 볼 수 있는 기사 전체 — 상단 KPI('총 수집 기사'·'피칭 기회')의 범위다.
  //
  // 이 둘은 원래 where만 써서 카테고리를 안 가렸고, 그래서 한국·대만·GV 탭이 전부 같은
  // 숫자(전체 건수)를 보여줬다(2026-09-22 소윤 지적). 나머지 KPI 두 개는 이미 갈려 있었다
  // (포트폴리오사 노출=portfolioWhere, 스파크랩 직접 언급=sparklabsWhere).
  //
  // 한국만 competitor·industry_trend를 포함한다 — 그 두 카테고리의 감시대상이 전부 한국
  // AC·VC·업계라서다. REGION_VIEWS에서 업계 모니터링 탭이 한국에만 있는 것과 같은 이유.
  // 'unrelated'는 어디에도 넣지 않는다(분석기가 무관하다고 판정한 것).
  const regionSelfCond =
    region === 'tw'
      ? { category: 'sparklabs_self' as string, matchedKeyword: TW_SELF_KEYWORD }
      : region === 'gv'
        ? { category: 'sparklabs_self' as string, matchedKeyword: { in: GV_SELF_KEYWORDS } }
        : { category: 'sparklabs_self' as string, matchedKeyword: { notIn: OVERSEAS_SELF_KEYWORDS } };
  const regionWhere = {
    ...where,
    OR: region === 'kr'
      ? [
          { category: 'portfolio_company' as string },
          { category: 'competitor' as string },
          { category: 'industry_trend' as string },
          regionSelfCond,
        ]
      : [{ category: pfCategory as string }, regionSelfCond],
  };
  const negOr = [{ tone: 'NEGATIVE' as string | null }, ...NEGATIVE_KEYWORDS.map(k => ({ title: { contains: k } }))];
  // 긍정 하이라이트용 — AI 긍정 톤 + 명확한 호재 키워드
  const POSITIVE_KEYWORDS = ['투자 유치', '시리즈', '상장', '수상', '선정', 'MOU', '파트너십', '업무협약', '출시', '런칭', '흑자', '수출', '돌파', '체결'];
  const posOr = [{ tone: 'POSITIVE' as string | null }, ...POSITIVE_KEYWORDS.map(k => ({ title: { contains: k } }))];

  // 언급률 비교용 직전 동일 기간
  const spanMs = until.getTime() - since.getTime();
  const prevUntil = new Date(since.getTime() - 1);
  const prevSince = new Date(prevUntil.getTime() - spanMs);

  // "3년" 등 긴 기간을 고르면 직전 기간이 실제 데이터 시작일(2023.1.19) 이전까지 걸쳐서,
  // "직전 3년"이라고 표시해도 사실은 그중 데이터 있는 마지막 몇 개월만 비교하는 셈이라 오해하기
  // 쉬웠음(2026-08-06 확인). 직전 기간의 시작을 실제 데이터가 있는 시점으로 당겨서 라벨에 쓰고,
  // 그 결과 직전 기간이 원래 길이의 절반도 안 남으면 증감%는 아예 표시하지 않는다.
  // 급증 배너: 기간 선택과 무관하게 "최근 3일 vs 직전 60일(백필 포함)" — KST 기준
  const now = getKstNow();
  const rc = new Date(now); rc.setUTCDate(rc.getUTCDate() - 3); rc.setUTCHours(0, 0, 0, 0);
  const bl = new Date(now); bl.setUTCDate(bl.getUTCDate() - 63); bl.setUTCHours(0, 0, 0, 0);

  const [
    total, portfolioCount, pitchCount,
    articles, pitches,
    spikeRecent, spikeBaseline, crisisNeg, portfolioTargets,
    competitorArticles, sparklabsMentions, portfolioTop15, portfolioNeg, sparklabsArticles, portfolioPos,
    earliestPortfolio,
  ] = await Promise.all([
    needKpi ? prisma.article.count({ where: regionWhere }) : 0,
    needKpi ? prisma.article.count({ where: portfolioWhere }) : 0,
    needKpi ? prisma.article.count({ where: { ...regionWhere, pitchScore: { gte: 75 } } }) : 0,
    // "최근 수집 기사" 탭용 — 카테고리 통합 후 priorityScore로 자르면 sparklabs_self(100)·
    // portfolio_company(70)가 competitor(50)·industry_trend(40)를 밀어내 AC·VC/스타트업계
    // 필터를 눌러도 몇 건 안 보이는 문제가 있었음(industry_trend은 전체 기사의 대다수를 차지하는데도
    // 우선순위가 낮아 상위 400건 풀에서부터 밀려남). 카테고리별로 따로 뽑아 합쳐 각 필터가
    // 최소한의 건수를 보장받게 한다. AC·VC·스타트업계는 노이즈성 기사가 상대적으로 많아
    // priorityScore 상위 15건으로 더 좁게(=중요하다고 판단된 것만) 제한.
    //
    // 50으로 늘려봤다가(2026-08-14 시도) 되돌림 — AC·VC 스캔들 기사는 priorityScore가
    // 뒤집혀서 오르는 로직 때문에, 후보를 50으로 늘리면 "날짜순 전체보기"(무필터, 상위
    // 120건)에서 AC·VC가 12행→26행으로 늘고 그만큼 포트폴리오사가 40행→25건으로 줄어드는
    // 트레이드오프가 실측으로 확인됨. AC·VC·스타트업계 필터를 눌렀을 때 15건 제한은 남지만,
    // 기본 화면(전체보기)에서 포트폴리오사 비중을 지키는 쪽을 택함.
    needArticles
      // 정책·지원사업 / 투자·펀드(깡프로·데모데이 큐레이션)도 DB에 쌓이게 한다(2026-10-28 소윤). 분석을 안 타 priorityScore가
      // 0이라 점수순이면 밀린다 — 날짜순으로 조회 기간 것을 읽는다(최근 3일 보장 방식, 건수가 적으면 전부).
      ? Promise.all(Object.entries({ sparklabs_self: 150, portfolio_company: 150, competitor: 15, industry_trend: 15, policy_support: 150, fund_invest: 100 }).map(([category, take]) =>
          fetchRecentTabArticles(where, category, take, now, category === 'portfolio_company' || category === 'policy_support' || category === 'fund_invest' ? 3 : undefined),
        ).concat(
          // 깡프로·데모데이에서 업계 동향(competitor)으로 나눈 기사 — 분석을 안 타(analyzedAt 없음) 점수가 0이라 위 상위 15건에 못 든다.
          // 조회 기간 것을 따로 읽는다(2026-10-28 소윤).
          prisma.article.findMany({
            where: { ...where, category: 'competitor', analyzedAt: null },
            orderBy: { pubDate: 'desc' }, take: 80, select: LIST_SELECT,
          }),
        )).then(arr => arr.flat().filter((a, i, all) => all.findIndex(x => x.id === a.id) === i))
      : EMPTY,
    // take:20이면 회사 하나가 같은 사건을 거의 동일한 제목으로 여러 매체에 실어(예: IPO
    // 뉴스가 11건 전부 pitchScore 100) 상위 20건을 독점할 수 있다. 그러면 바로 아래
    // 회사·주제별 다양성 필터(dedupedPitches)를 통과할 후보가 그 회사 1건만 남는다
    // (2026-09-07 실사용: 스카이랩스 IPO 기사 11건이 20건을 다 채워 다른 회사 20여 건이
    // 다양성 필터 이전에 잘려나갔고, 화면엔 카드 1개만 남았다). 200으로 넉넉히 가져와
    // 다양성 필터가 실제로 고를 재료를 준다 — 화면 표시는 어차피 상위 5개로 자른다.
    // regionWhere로 지사를 가른다 — 원래 where만 써서 카테고리를 안 가렸고, 그래서 GV 탭
    // 피칭 카드에 한국 기사가 떴다(2026-09-22). 바로 위 '피칭 기회' KPI는 이미 regionWhere로
    // 갈려 있어서 숫자(GV 9건)와 아래 목록(한국 기사)이 서로 다른 것을 가리키고 있었다.
    needPortfolio
      ? prisma.article.findMany({ where: { ...regionWhere, pitchScore: { gte: 60 } }, orderBy: { pitchScore: 'desc' }, take: 200, select: LIST_SELECT })
      : EMPTY,
    needSpikes ? prisma.article.findMany({ where: { pubDate: { gte: rc, lte: now }, isNoise: false, category: pfCategory }, select: { id: true, title: true, titleEn: true, titleKo: true, link: true, source: true, pubDate: true, matchedKeyword: true, category: true, tone: true } }) : EMPTY,
    needSpikes ? prisma.article.findMany({ where: { pubDate: { gte: bl, lt: rc }, isNoise: false, category: pfCategory }, select: { matchedKeyword: true } }) : EMPTY,
    // 실시간 위기 감지용: 기간 선택과 무관하게 "최근 3일" 포트폴리오 부정 기사
    needPortfolio ? prisma.article.findMany({ where: { pubDate: { gte: rc, lte: now }, isNoise: false, category: pfCategory, OR: negOr }, select: { id: true, title: true, titleEn: true, titleKo: true, link: true, source: true, pubDate: true, matchedKeyword: true, category: true, tone: true }, take: 800 }) : EMPTY,
    // 표시 단계 관련성 가드용: 포트폴리오 감시대상 키워드맵 (primaryKeyword → [이름·영문·보조])
    prisma.monitoringTarget.findMany({ where: { category: pfCategory, status: 'ACTIVE' }, select: { primaryKeyword: true, name: true, englishName: true, helperKeywords: true, portfolioStatus: true } }),
    // 경쟁사 모니터링 섹션용: 기간 내 competitor 기사 전체(matchedKeyword=실제 경쟁사명별 집계)
    // 펀드 결성 기사(투자·펀드 칸, matchedKeyword = 결성한 운용사)도 하우스별로 같이 센다 — 누가 펀드를 만들었는지 보려고(2026-11-03 회의).
    needCompetitor ? prisma.article.findMany({ where: { pubDate: { gte: since, lte: until }, isNoise: false, OR: [{ category: 'competitor' }, { category: 'fund_invest', curationTopic: 'fund', matchedKeyword: { notIn: FUND_SOURCE_KEYWORDS }, isOverseas: { not: true } }] }, orderBy: { pubDate: 'desc' }, select: { id: true, title: true, titleEn: true, titleKo: true, source: true, pubDate: true, link: true, tone: true, matchedKeyword: true }, take: 3000 }) : EMPTY,
    // 경쟁사 비교 기준선: 기간 내 '스파크랩' 언급 기사 수 (엔티티 자체 + 제목 언급)
    needCompetitor ? prisma.article.count({ where: { pubDate: { gte: since, lte: until }, isNoise: false, OR: [{ category: 'sparklabs_self' }, { title: { contains: '스파크랩' } }, { relatedCompanies: { contains: '스파크랩' } }] } }) : 0,
    // 가장 많이 언급된 포트폴리오사 TOP 15 (기간 내 노출 건수) — 업계 키워드 제외
    needPortfolio ? prisma.article.groupBy({ by: ['matchedKeyword'], where: { ...portfolioWhere, matchedKeyword: { notIn: INDUSTRY_TREND_KEYWORDS } }, _count: { _all: true }, orderBy: { _count: { matchedKeyword: 'desc' } }, take: 15 }) : EMPTY,
    // 포트폴리오 부정 기사 (기간 내 부정 논조 — 회사·제목 확인용)
    needPortfolio ? prisma.article.findMany({ where: { ...portfolioWhere, OR: negOr }, orderBy: { pubDate: 'desc' }, select: { id: true, title: true, titleEn: true, titleKo: true, link: true, source: true, pubDate: true, matchedKeyword: true, tone: true, riskFlag: true }, take: 80 }) : EMPTY,
    // 스파크랩 자사 기사 — 톤 분석·매체 분포에 쓰고, 상단 KPI '스파크랩 직접 언급'의
    // 숫자도 이 목록의 길이다(그래서 KPI가 필요한 탭에서는 같이 읽어야 한다).
    needKpi || needSparklabs
      ? prisma.article.findMany({ where: sparklabsWhere, orderBy: { pubDate: 'desc' }, select: { id: true, title: true, titleEn: true, titleKo: true, link: true, source: true, pubDate: true, tone: true, matchedKeyword: true, category: true, riskFlag: true }, take: 300 })
      : EMPTY,
    // 포트폴리오 긍정 하이라이트 (호재 기사)
    needPortfolio ? prisma.article.findMany({ where: { ...portfolioWhere, OR: posOr }, orderBy: [{ priorityScore: 'desc' }, { pubDate: 'desc' }], select: { id: true, title: true, titleEn: true, titleKo: true, link: true, source: true, pubDate: true, matchedKeyword: true, tone: true }, take: 120 }) : EMPTY,
    // "3년" 등 긴 기간을 고르면 직전 기간이 실제 데이터 시작일(2023.1.19) 이전까지 걸쳐서,
    // "직전 3년"이라고 표시해도 사실은 그중 데이터 있는 마지막 몇 개월만 비교하는 셈이라 오해하기
    // 쉬웠음(2026-08-06 확인). 직전 기간의 시작을 실제 데이터가 있는 시점으로 당겨서 라벨에 쓰고,
    // 그 결과 직전 기간이 원래 길이의 절반도 안 남으면 증감%는 아예 표시하지 않는다.
    // (TOP15 증감 라벨에만 쓰므로 포트폴리오사 탭에서만 읽는다.)
    needPortfolio ? prisma.article.aggregate({ where: { category: pfCategory, isNoise: false }, _min: { pubDate: true } }) : null,
  ]);

  const earliestPortfolioDate = earliestPortfolio?._min.pubDate ?? null;
  const effectivePrevSince = earliestPortfolioDate && earliestPortfolioDate > prevSince ? earliestPortfolioDate : prevSince;
  const prevSpanMs = prevUntil.getTime() - prevSince.getTime();
  const effectivePrevSpanMs = prevUntil.getTime() - effectivePrevSince.getTime();
  const portfolioTopHasEnoughPrevData = prevSpanMs <= 0 || effectivePrevSpanMs / prevSpanMs >= 0.5;

  // TOP15 증감%(같은 길이 직전 기간 대비) — TOP15 회사로만 범위 좁혀 추가 조회
  const top15Keywords = portfolioTop15.map(g => g.matchedKeyword);
  const [prevTop15Counts, top15RecentByCompany] = top15Keywords.length > 0 ? await Promise.all([
    prisma.article.groupBy({ by: ['matchedKeyword'], where: { pubDate: { gte: prevSince, lte: prevUntil }, isNoise: false, category: pfCategory, matchedKeyword: { in: top15Keywords } }, _count: { _all: true } }),
    // 회사 이름에 마우스를 올리면(모바일은 탭) 뜨는 미리보기용 — 회사별로 개별 조회해야
    // 언급량이 큰 회사가 "최근" 슬롯을 다 차지하는 걸 막고 회사마다 최근 기사를 보장받는다.
    // 같은 사건이 여러 매체에 다른 문구로 실려 3칸이 전부 같은 내용으로 채워지는 걸 막기 위해
    // 넉넉히(15건) 가져온 뒤 clusterArticles로 같은 사건을 묶어 대표 1건씩만 남긴다.
    Promise.all(top15Keywords.map(k =>
      prisma.article.findMany({ where: { ...portfolioWhere, matchedKeyword: k }, orderBy: { pubDate: 'desc' }, select: { id: true, title: true, titleEn: true, titleKo: true, link: true, source: true, pubDate: true }, take: 15 }),
    )),
  ]) : [[], []];
  const prevCountOf = new Map(prevTop15Counts.map(g => [g.matchedKeyword, g._count._all]));

  // 스포츠·게임·연예·광고 강제 제외 (제목·URL·매체) — 표시되는 모든 기사 리스트에 공통 적용
  const notNoise = (a: { title: string; link: string; source: string }) =>
    !isBlockedNoise({ title: a.title, link: a.link, source: a.source });

  const recentArticlesOf = new Map(top15Keywords.map((k, i) => {
    const filtered = top15RecentByCompany[i]!.filter(notNoise);
    // matchedKeyword를 안 넘겨서 회사명 일치가 아니라 순수 제목 유사도로만 묶는다 —
    // 이 회사의 다른 사건(예: 투자유치와 신제품출시)까지 하나로 뭉치면 안 되기 때문.
    const deduped = clusterArticles(filtered).map(c => c.rep);
    return [k, deduped.slice(0, 3)];
  }));

  // 경쟁사 모니터링 통계: DB에 실제 수집된 경쟁사(matchedKeyword)별 노출량·TOP3 기사·부정 기사.
  // (주가 기사 등 competitor 카테고리 노이즈는 지금은 그대로 — 추후 프롬프트 튜닝에서 정리)
  // 경쟁사 영문명 (카드 부제로 표시) — DB의 감시대상 정보에서 가져온다
  // 경쟁사 영문명·자사 감시대상·마지막 수집시각은 서로 의존하지 않는다 — 예전엔 함수
  // 곳곳에서 따로 await 해 왕복을 3번 썼다. 한 번에 묶는다(2026-10-06).
  const [competitorTargets, sparklabsTargets, lastCollectLog] = await Promise.all([
    needCompetitor
      ? prisma.monitoringTarget.findMany({ where: { category: 'competitor' }, select: { primaryKeyword: true, englishName: true } })
      : EMPTY,
    prisma.monitoringTarget.findMany({
      where: { category: 'sparklabs_self', status: 'ACTIVE' },
      select: { primaryKeyword: true, name: true, englishName: true, helperKeywords: true },
    }),
    prisma.runLog.findFirst({ where: { runType: 'daily-collect', status: 'SUCCESS' }, orderBy: { finishedAt: 'desc' }, select: { finishedAt: true } }),
  ]);
  // EN 화면에서는 등록된 영문명을 회사 이름 자리에 그대로 쓴다(없으면 한국어 이름).
  // 등록된 영문명 → 사전(en.ts) → 한국어 원문 순서로 고른다. matchedKeyword가 primaryKeyword와
  // 다르게 잡히는 경우(보조키워드로 매칭)에도 사전이 받아주도록 t()를 마지막에 둔다.
  const displayCompetitor = (koName: string) =>
    insightLocale === 'en' ? (competitorEnglishOf.get(koName) || tr(koName)) : koName;
  const competitorEnglishOf = new Map(
    competitorTargets.filter(t => t.englishName).map(t => [t.primaryKeyword, t.englishName as string]),
  );

  type CompetitorAgg = Omit<CompetitorStatView, 'trend'> & { titles: string[] };
  const competitorStatMap = new Map<string, CompetitorAgg>();
  // 카드의 "기사" 탭에 보여줄 최대 개수 — 예전엔 3건 고정이었는데, 스크롤로 더 볼 수 있게 늘림.
  const ARTICLES_PER_CARD = 20;
  for (const a of competitorArticles) {
    if (!notNoise(a)) continue;
    const name = a.matchedKeyword;
    // '업계 전반'은 특정 하우스가 아닌 투자 시장 동향(깡프로·데모데이 큐레이션) — 하우스별 순위에 회사처럼 끼우지 않는다.
    if (!name || name === MARKET_KEYWORD) continue;
    let s = competitorStatMap.get(name);
    if (!s) {
      s = { name: displayCompetitor(name), english: insightLocale === 'en' ? '' : (competitorEnglishOf.get(name) ?? ''), count: 0, negCount: 0, articles: [], negatives: [], titles: [] };
      competitorStatMap.set(name, s);
    }
    s.count++;
    // 토큰 경계 매칭(hasNegativeKeyword/hasCrisisKeyword) — 부분일치(예: "우수사례"의 "수사")로
    // 인한 오탐을 피한다. 2026-08-05, tone 필드 오탐과 같은 원인으로 여기도 같이 발견·수정.
    const neg = a.tone === 'NEGATIVE' || hasNegativeKeyword(a.title) || !!hasCrisisKeyword(a.title);
    if (neg) s.negCount++;
    // titleEn을 빼먹으면 EN 화면에서 경쟁사 카드 제목만 한국어로 남는다(번역 캐시를 못 찾음).
    const art = { id: a.id, title: a.title, titleEn: a.titleEn ?? null, titleKo: a.titleKo ?? null, source: normalizeSource(a.source), pubDate: a.pubDate, link: a.link, neg }; // 입력이 최신순
    if (s.articles.length < ARTICLES_PER_CARD) s.articles.push(art);
    if (neg) s.negatives.push(art);
    if (s.titles.length < 40) s.titles.push(a.title); // AI 트렌드 요약 입력용(최신순)
  }
  // 바차트·AI 총평: 건수 내림차순 상위 10곳 (기존 동작 유지)
  const competitorAggs = Array.from(competitorStatMap.values()).sort((a, b) => b.count - a.count).slice(0, 10);

  // 카드: 고정 12개 (순서 고정, 기사 수와 무관) — 목록은 insights.ts에서 가져옴(사전계산과 공유)
  const pinnedAggs = PINNED_COMPETITORS.map(({ keyword, displayName }) => {
    const agg = competitorStatMap.get(keyword);
    const name = displayName ?? keyword;
    if (!agg) return { name: displayCompetitor(keyword), english: insightLocale === 'en' ? '' : (competitorEnglishOf.get(keyword) ?? ''), count: 0, negCount: 0, articles: [], negatives: [], titles: [] };
    return { ...agg, name };
  });

  // 대시보드 AI 요약(위기 원인·경쟁사 트렌드) 사전계산 배치가 오늘(KST) 정상 실행됐는지 —
  // 이 값 하나로 두 섹션(경쟁사 트렌드/아래 위기 카드) 모두 "사전계산 신뢰 여부"를 판단한다.
  // 배치가 안 돌았으면(크론 실패) 예전처럼 그 자리에서 실시간 AI 호출로 자동 대체한다.
  // 사전계산 결과를 실제로 읽는 탭(경쟁사 트렌드·위기 원인·카테고리 펄스)에서만 확인한다.
  const batchFresh = (needCompetitor || needPortfolio || needPulses) ? await wasInsightsBatchFreshToday() : false;

  // AI 트렌드 요약(대시보드 상위 10곳 + 고정 12개 카드) — 기본 기간(최근 3개월)일 때만
  // 사전계산 결과를 쓴다. 사용자가 기간을 직접 고르면(비기본 범위) 그 조합은 크론이 미리
  // 계산해두지 않으므로 예전처럼 그 자리에서 계산한다.
  // (2026-07-31: 고정 12개 카드도 top10과 함께 사전계산 대상에 포함 — 예전엔 카드 12개가
  //  매 로드마다 실시간 LLM 호출이라 대시보드가 여전히 느렸다.)
  // 요약 실패는 화면을 막지 않는다(해당 블록만 빠짐).
  let overallTrend: string[] | null;
  let companyTrends: (string[] | null)[];
  let pinnedCompanyTrends: (string[] | null)[];
  // 하루 한 번만 재계산 — 오늘 날짜(KST)를 키에 포함해 같은 날엔 몇 번을 봐도 캐시 재사용
  const trendCacheKey = `${from}_${to}_${fmt(getKstNow())}`;
  // 프롬프트에 "이 기간" 대신 실제 기간을 쓰게 — 일수를 보기 좋은 단위로 변환 (예: 3개월간, 7일간)
  const periodDays = Math.max(1, Math.round((new Date(`${to}T00:00:00`).getTime() - new Date(`${from}T00:00:00`).getTime()) / 86400000) + 1);
  const periodPhrase = periodDays >= 300 ? `${Math.round(periodDays / 365)}년간`
    : periodDays >= 25 ? `${Math.round(periodDays / 30)}개월간`
    : `${periodDays}일간`;
  if (!needCompetitor) {
    // 경쟁사 패널을 안 그리는 탭에서는 요약 자체가 쓰이지 않는다(실시간 LLM 폴백도 돌면 안 된다).
    overallTrend = null;
    companyTrends = [];
    pinnedCompanyTrends = [];
  } else if (isDefaultRange && batchFresh) {
    const pre = await getPrecomputedCompetitorInsights(insightLocale);
    overallTrend = pre.overall?.lines ?? null;
    companyTrends = competitorAggs.map(c => pre.byCompany.get(c.name)?.points ?? null);
    pinnedCompanyTrends = pinnedAggs.map(c => pre.byCompany.get(c.name)?.points ?? null);
  } else {
    [overallTrend, companyTrends, pinnedCompanyTrends] = await Promise.all([
      summarizeOverallTrend(
        competitorAggs.map(c => ({ name: c.name, count: c.count, negCount: c.negCount })),
        competitorAggs.flatMap(c => c.titles.slice(0, 6)),
        sparklabsMentions,
        trendCacheKey,
        periodPhrase,
      ),
      Promise.all(
        competitorAggs.map(c =>
          summarizeCompetitorTrend(c.name, c.titles, sparklabsMentions, c.count, trendCacheKey, periodPhrase),
        ),
      ),
      Promise.all(
        pinnedAggs.map(c =>
          summarizeCompetitorTrend(c.name, c.titles, sparklabsMentions, c.count, trendCacheKey, periodPhrase),
        ),
      ),
    ]);
  }
  // AC·VC(경쟁사)/스타트업계(업계동향) "지금 흐름" 한 줄 — 포트폴리오 급증 배너 옆에 나란히 표시.
  // 급증 배너와 같은 "최근 3일" 창(rc~now)을 그대로 써서 두 배너의 시점이 어긋나 보이지 않게 한다.
  let categoryPulses: Map<string, string>;
  if (!needPulses) {
    // 기사 DB 탭에서만 쓰는 배너다. 다른 탭에서 돌리면 사전계산이 없을 때 실시간 LLM
    // 폴백까지 타서, 화면에 나오지도 않는 문장을 만드느라 기다리게 된다.
    categoryPulses = new Map();
  } else if (batchFresh) {
    const pre = await getPrecomputedCategoryPulses(insightLocale);
    categoryPulses = new Map([...pre].map(([k, v]) => [k, v.line]));
  } else {
    const pulseCacheKey = `pulse_${fmt(getKstNow())}`;
    const [competitorRecent, industryRecent] = await Promise.all([
      prisma.article.findMany({ where: { pubDate: { gte: rc, lte: now }, isNoise: false, category: 'competitor' }, select: { title: true, titleEn: true, titleKo: true, link: true, source: true }, take: 300 }),
      prisma.article.findMany({ where: { pubDate: { gte: rc, lte: now }, isNoise: false, category: 'industry_trend' }, select: { title: true, titleEn: true, titleKo: true, link: true, source: true }, take: 300 }),
    ]);
    const [competitorPulse, industryPulse] = await Promise.all([
      summarizeCategoryPulse('AC·VC(경쟁사)', competitorRecent.filter(a => !isBlockedNoise(a)).map(a => a.title), pulseCacheKey, '최근 3일간'),
      summarizeCategoryPulse('스타트업계(업계동향)', industryRecent.filter(a => !isBlockedNoise(a)).map(a => a.title), pulseCacheKey, '최근 3일간'),
    ]);
    categoryPulses = new Map();
    if (competitorPulse) categoryPulses.set('competitor', competitorPulse);
    if (industryPulse) categoryPulses.set('industry_trend', industryPulse);
  }

  const [fundSummaries, sparkLabsFundSummary] = await Promise.all([
    needCompetitor ? getCompetitorFundSummaries(pinnedAggs.map(c => c.name)) : new Map<string, CompetitorFundSummary>(),
    // 스파크랩 펀드 현황 표는 스파크랩 탭(한국)에만 그린다.
    needSparklabs ? getSparkLabsFundSummary() : null,
  ]);
  const competitors: CompetitorStatView[] = competitorAggs.map(({ titles, ...c }, i) => ({
    ...c,
    trend: companyTrends[i],
    fundSummary: fundSummaries.get(c.name) ?? null,
  }));
  const pinnedCompetitors: CompetitorStatView[] = pinnedAggs.map(({ titles, ...c }, i) => ({
    ...c,
    trend: pinnedCompanyTrends[i],
    fundSummary: fundSummaries.get(c.name) ?? null,
  }));

  // 기존 DB에 쌓인 부분일치 노이즈(예: '노리'→'노리지만', '리코'→'인실리코')를
  // 표시 단계에서 토큰 매칭으로 제거. (DB는 수정하지 않음 — 아침 승인 후 cleanup 스크립트로 영구정리 예정)
  const portfolioKeyMap = new Map<string, string[]>();
  for (const t of portfolioTargets) {
    const keys = [t.primaryKeyword, t.name, t.englishName, ...(t.helperKeywords ?? '').split(',')]
      .map(k => (k ?? '').trim())
      .filter(k => k.length >= 2);
    portfolioKeyMap.set(t.primaryKeyword, Array.from(new Set(keys)));
  }
  // 스파크랩 자사 키워드맵 — sparklabs_self도 강한 식별자(토큰)로 오매칭(예: '스파크랩' 키워드에 걸린 야구 기사) 제거
  const sparklabsKeyMap = new Map<string, string[]>();
  for (const t of sparklabsTargets) {
    const keys = [t.primaryKeyword, t.name, t.englishName, ...(t.helperKeywords ?? '').split(',')]
      .map(k => (k ?? '').trim())
      .filter(k => k.length >= 2);
    sparklabsKeyMap.set(t.primaryKeyword, Array.from(new Set(keys)));
  }
  // 회사/조직명이 제목에 토큰으로 등장해야 통과 (포트폴리오 + 스파크랩 자사). 그 외 카테고리는 통과.
  //
  // GV(portfolio_company_gv)도 포함한다 — 영문 제목은 한국어처럼 단어 경계가 뚜렷해
  // 토큰 매칭이 제대로 듣고, Woo·42·Castle·Origin처럼 흔한 영어 단어가 사명이라 이 가드가
  // 특히 필요하다. 대만만 빠져 있는 건 중문이 띄어쓰기가 없어 토큰 매칭이 성립하지 않기 때문.
  const PF_NAME_GUARD = new Set(['portfolio_company', 'portfolio_company_gv']);
  const passesName = (a: { category: string; matchedKeyword: string; title: string }) => {
    if (!PF_NAME_GUARD.has(a.category) && a.category !== 'sparklabs_self') return true;
    const map = PF_NAME_GUARD.has(a.category) ? portfolioKeyMap : sparklabsKeyMap;
    const keys = map.get(a.matchedKeyword) ?? [a.matchedKeyword];
    return keys.some(k => matchesAsToken(a.title, k));
  };
  // KPI 카드("기사 제목에 '스파크랩'이 언급된 건수")·매체별 노출 분포·톤 분석 세 곳이 항상 같은
  // 숫자를 보도록, sparklabsWhere로 가져온 sparklabsArticles를 그대로(추가 필터 없이) 공통 기준으로 사용.
  // (요청에 따라 passesName 제목-토큰 재검증을 뺀 상태 — 동명이인·부분일치 오탐이 섞일 수 있음을 감안한 결정)
  const sparklabsCountFiltered = sparklabsArticles.length;
  // 중복 기사 제거: 제목 정규화 키 또는 동일 URL 기준으로 대표 1건만 (articles는 우선순위 desc 정렬 → 대표=상위)
  const dedupeSeen = new Set<string>();
  const cleanedArticles = articles
    .filter(notNoise)
    .filter(passesName)
    .filter(a => {
      const tk = normalizeTitleKey(a.title);
      const lk = 'L:' + a.link;
      if ((tk && dedupeSeen.has(tk)) || dedupeSeen.has(lk)) return false;
      if (tk) dedupeSeen.add(tk);
      dedupeSeen.add(lk);
      return true;
    });


  // 위기 카드: 최근 3일 부정 기사로 감지(항상 실시간) 후, 회사별 AI 원인요약 문장만 주입.
  // 원인 문장은 사전계산(daily-collect 크론) 결과를 우선 쓰고, 아래 3가지 경우로 나뉜다.
  // - 오늘 배치가 정상 실행됐고 이 회사 결과가 있음 → 그대로 사용(source: ai)
  // - 오늘 배치는 정상 실행됐는데 이 회사만 없음(신규 위기·신규 회사) → 휴리스틱으로 대체,
  //   폴백임을 화면에 명시(source: fallback) — 두 경우를 구분해야 "AI가 실제로 분석한 원인"과
  //   "그냥 키워드 매칭 기본 문구"를 혼동하지 않는다.
  // - 오늘 배치 자체가 안 돎(크론 실패) → 예전처럼 그 자리에서 실시간 호출, 화면은 평소와 동일
  // (센터/기관 명칭 제외는 detectCrises() 내부(insights.ts)에서 처리 — page.tsx에서 중복 필터링하지 않음)
  const crisesRaw = detectCrises(crisisNeg.filter(notNoise).filter(passesName) as ArticleLite[]);
  const precomputedCauses = batchFresh
    ? await getPrecomputedCrisisCauses(crisesRaw.map(c => c.company), insightLocale)
    : new Map<string, { cause: string; computedAt: Date }>();
  const crises = await Promise.all(
    crisesRaw.map(async c => {
      const pre = precomputedCauses.get(c.company);
      if (pre) return { ...c, cause: pre.cause, causeSource: 'ai' as InsightSource, causeComputedAt: pre.computedAt as Date | null };
      if (batchFresh) return { ...c, cause: crisisFallbackCause(c.reasonKeywords), causeSource: 'fallback' as InsightSource, causeComputedAt: null };
      const realtime = await summarizeCrisisCause(c.company, c.titles);
      return realtime
        ? { ...c, cause: realtime, causeSource: 'ai' as InsightSource, causeComputedAt: null }
        : { ...c, cause: crisisFallbackCause(c.reasonKeywords), causeSource: 'fallback' as InsightSource, causeComputedAt: null };
    }),
  );
  // 위기 카드가 많을 때만 상단에 종합요약 — 1~2건이면 카드 자체가 이미 짧아 요약이 불필요.
  const crisisOverview = crises.length > CRISIS_SUMMARY_THRESHOLD
    ? await summarizeCrisisOverview(crises.map(c => ({ company: c.company, negCount: c.negCount, cause: c.cause })))
    : null;

  // 포트폴리오사 선택 필터: 드롭다운 목록 + (선택 시) 해당 회사의 기간 내 기사 전체.
  const portfolioNames = portfolioTargets
    .map(t => ({ value: t.primaryKeyword, label: insightLocale === 'en' ? (t.englishName || tr(t.name)) : t.name }))
    .sort((a, b) => a.label.localeCompare(b.label, insightLocale === 'en' ? 'en' : 'ko'));
  const selectedCompanyName = company
    ? (() => {
        const target = portfolioTargets.find(x => x.primaryKeyword === company);
        if (!target) return company;
        return insightLocale === 'en' ? (target.englishName || tr(target.name)) : target.name;
      })()
    : undefined;
  let companyArticles: typeof cleanedArticles = [];
  // 회사 필터 결과는 기사 DB 탭에서만 그린다.
  if (company && needArticles) {
    const rows = await prisma.article.findMany({
      where: { pubDate: { gte: since, lte: until }, isNoise: false, category: pfCategory, matchedKeyword: company },
      orderBy: [{ pubDate: 'desc' }],
      take: 300,
      select: LIST_SELECT,
    });
    const keys = portfolioKeyMap.get(company) ?? [company];
    companyArticles = rows.filter(notNoise).filter(a => keys.some(k => matchesAsToken(a.title, k)));
  }

  // 포트폴리오 TOP 15 (표시명 매핑) + 부정 기사(관련성 가드 후 상위 15건)
  // EN 화면이면 감시대상에 등록된 공식 영문명(englishName)을 쓴다. 없으면 한국어 이름 그대로 —
  // 임의로 로마자화하면 회사가 실제로 쓰는 표기와 어긋나서 오히려 못 알아본다.
  const portfolioNameOf = new Map(
    portfolioTargets.map(t => [t.primaryKeyword, insightLocale === 'en' ? (t.englishName || tr(t.name)) : t.name]),
  );
  const portfolioStatusOf = new Map(portfolioTargets.map(t => [t.primaryKeyword, t.portfolioStatus]));
  const curatedCompetitorIds = new Set(
    needArticles
      ? (await prisma.article.findMany({ where: { id: { in: cleanedArticles.filter(a => a.category === 'competitor').map(a => a.id) }, analyzedAt: null }, select: { id: true } })).map(a => a.id)
      : [],
  );
  const enrichedArticles = cleanedArticles.map(a => ({
    ...a,
    // 깡프로·데모데이 큐레이션 — 점수가 없어 '날짜순 전체보기'(점수 상위 120건)에서 밀리므로 목록이 따로 넣는다.
    curated: a.category === 'policy_support' || a.category === 'fund_invest' || curatedCompetitorIds.has(a.id),
    companyName: a.category === 'portfolio_company' ? (portfolioNameOf.get(a.matchedKeyword) ?? a.matchedKeyword) : undefined,
    portfolioStatus: a.category === 'portfolio_company' ? (portfolioStatusOf.get(a.matchedKeyword) ?? null) : null,
  }));
  const enrichedCompanyArticles = companyArticles.map(a => ({
    ...a,
    companyName: portfolioNameOf.get(a.matchedKeyword) ?? a.matchedKeyword,
    portfolioStatus: portfolioStatusOf.get(a.matchedKeyword) ?? null,
  }));
  // 정책·지원사업 / 투자·펀드 — 깡프로·데모데이 큐레이션(policy-collect.ts → policy-classify.ts)이 나눈 기사. 회사가 아니라 주제로
  // 묶인 것이라 포트폴리오 이름 매핑이 없다. 위의 큰 Promise.all 튜플은 구조 분해 순서에
  // 의존해서 한 칸만 끼워 넣어도 전부 밀리므로, 이 탭 것만 따로 읽는다.
  const policyArticles = needPolicy
    ? (await prisma.article.findMany({
        // 투자·펀드는 국내 소식만 — 해외 딜은 Inter(해외 트렌드) 영역이다(2026-10-28 소윤). 판정 전 기사(null)는 보여준다.
        // 정책 탭에서 생태계·동향은 뺀다 — 업계 동향 탭이 보여준다(2026-10-28 소윤, DB 분류는 그대로).
        where: { ...where, ...((tab as string) === 'fund'
          ? { category: 'fund_invest', OR: [{ isOverseas: null }, { isOverseas: false }] }
          : { category: 'policy_support', OR: [{ curationTopic: null }, { curationTopic: { not: 'ecosystem' } }] }) },
        orderBy: [{ pubDate: 'desc' }],
        take: 300,
        select: { ...LIST_SELECT, bodyText: true, curationTopic: true },
      })).map(({ bodyText, ...a }) => ({
        ...a, companyName: undefined, portfolioStatus: null,
        // 카드에 한 줄 미리보기 — 본문 첫머리(머리 괄호 안내문은 뗀다). 본문 전체를 화면에 넘기지 않는다.
        snippet: cleanSnippet(bodyText, 140),
      }))
    : EMPTY;
  // 업계 동향 탭 아래 '업계 전반·생태계' 목록 — 깡프로·데모데이에서 나눈 것 중 특정 하우스가 아닌 소식
  // (투자 시장 동향 = competitor '업계 전반', 창업 생태계·동향 = policy_support ecosystem). 하우스별 카드에는 안 들어가서 따로 보여 준다(2026-10-28 소윤).
  const industryCurated = needCompetitor
    ? (await prisma.article.findMany({
        where: { ...where, OR: [{ category: 'competitor', matchedKeyword: MARKET_KEYWORD }, { category: 'policy_support', curationTopic: 'ecosystem' }] },
        orderBy: { pubDate: 'desc' },
        take: 60,
        select: { id: true, title: true, titleKo: true, titleEn: true, link: true, source: true, pubDate: true, importance: true },
      }))
    : [];
  // 데모데이 주간 공고 정리(창업공고 TOP 10 · 정부지원사업 TOP 100) — 주차를 골라 보는 칸이라 조회 기간과 상관없이 전부 읽는다.
  // 주 2편씩이라 1년이어도 100건 남짓이다.
  const weeklyRoundups = tab === 'policy'
    ? (await prisma.article.findMany({
        where: { category: 'policy_support', isNoise: false, source: '데모데이', title: { contains: 'TOP' } },
        orderBy: { pubDate: 'desc' },
        take: 200,
        select: { id: true, title: true, link: true, source: true, pubDate: true },
      }))
    : [];

  const portfolioTop = portfolioTop15.map(g => {
    const count = g._count._all;
    const prevCount = prevCountOf.get(g.matchedKeyword) ?? 0;
    const changePct = prevCount > 0 ? Math.round(((count - prevCount) / prevCount) * 100) : (count > 0 ? null : 0);
    return {
      name: portfolioNameOf.get(g.matchedKeyword) ?? g.matchedKeyword,
      count,
      portfolioStatus: portfolioStatusOf.get(g.matchedKeyword) ?? null,
      changePct,
      recentArticles: recentArticlesOf.get(g.matchedKeyword) ?? [],
    };
  });
  // 증감% 비교 기준(직전 동일 기간) 안내용 — "2026.7.22 ~ 2026.7.28 대비" 형태로 표시
  const prettyUtc = (d: Date) => `${d.getUTCFullYear()}.${d.getUTCMonth() + 1}.${d.getUTCDate()}`;
  const portfolioTopPrevRangeLabel = `${prettyUtc(effectivePrevSince)} ~ ${prettyUtc(prevUntil)}`;
  // 긍정/부정 하이라이트: 회사(matchedKeyword)별로 묶어 "언급 매체 수" 많은 순 → 동률이면 최신순, TOP 3만.
  // (Article에 검색노출도 필드가 없어 매체 다양성을 대리 지표로 사용)
  const top3ByMedia = (rows: { id?: string; matchedKeyword: string; title: string; titleEn?: string | null; titleKo?: string | null; source: string; pubDate: Date; link: string; riskFlag?: string | null }[]) => {
    const g = new Map<string, { company: string; sources: Set<string>; rep: (typeof rows)[number] }>();
    for (const a of rows) {
      if (!notNoise(a)) continue;
      const keys = portfolioKeyMap.get(a.matchedKeyword) ?? [a.matchedKeyword];
      if (!keys.some(k => matchesAsToken(a.title, k))) continue;
      let e = g.get(a.matchedKeyword);
      if (!e) { e = { company: portfolioNameOf.get(a.matchedKeyword) ?? a.matchedKeyword, sources: new Set(), rep: a }; g.set(a.matchedKeyword, e); }
      e.sources.add(normalizeSource(a.source));
      if (new Date(a.pubDate).getTime() > new Date(e.rep.pubDate).getTime()) e.rep = a;
    }
    return Array.from(g.values())
      .sort((x, y) => y.sources.size - x.sources.size || new Date(y.rep.pubDate).getTime() - new Date(x.rep.pubDate).getTime())
      .slice(0, 3)
      // id·titleEn을 함께 넘긴다 — 없으면 EN 화면에서 제목이 한국어로 남는다(번역 캐시를 못 찾음).
      .map(e => ({ id: (e.rep as { id?: string }).id ?? '', company: e.company, title: e.rep.title, titleEn: e.rep.titleEn ?? null, titleKo: e.rep.titleKo ?? null, source: normalizeSource(e.rep.source), pubDate: e.rep.pubDate, link: e.rep.link, mediaCount: e.sources.size, riskFlag: e.rep.riskFlag ?? null }));
  };
  const portfolioNegatives = top3ByMedia(portfolioNeg);
  const portfolioPositives = top3ByMedia(portfolioPos);

  // 기획 피칭 중복 제거: 다양성 우선(서로 다른 기업·다른 주제).
  // 같은 기업(matchedKeyword) 1건, 같은 주제(pitchTopic 정규화) 1건만 — 나머지 접기.
  // pitches는 pitchScore desc 정렬 → 먼저 등장한 대표(고득점)를 남김.
  const seenPitchCompany = new Set<string>();
  const seenPitchTopic = new Set<string>();
  const dedupedPitches = pitches.filter(p => {
    const c = (p.matchedKeyword ?? '').trim();
    const t = normalizeTitleKey(p.pitchTopic ?? '');
    if (c && seenPitchCompany.has(c)) return false;
    if (t && seenPitchTopic.has(t)) return false;
    if (c) seenPitchCompany.add(c);
    if (t) seenPitchTopic.add(t);
    return true;
  });

  const lastCollectTime = lastCollectLog?.finishedAt;

  return {
    range: { from, to },
    kpi: { total, sparklabsCount: sparklabsCountFiltered, portfolioCount, pitchCount },
    articles: enrichedArticles,
    policyArticles,
    weeklyRoundups,
    industryCurated,
    portfolioNames,
    selectedCompany: company,
    selectedCompanyName,
    companyArticles: enrichedCompanyArticles,
    // 매체별 노출 분포 — 아래 톤 분석(toneArticles)과 반드시 같은 범위로 집계해야
    // "매체별 합계"와 "톤 분석 총합"이 서로 어긋나지 않는다. (passesName 제목-토큰 재검증 없음)
    sources: sourcesFromArticles(sparklabsArticles),
    pitches: dedupedPitches,
    crises,
    crisisOverview,
    spikes: detectSpikes(spikeRecent as ArticleLite[], spikeBaseline, 3, 60, {
      locale: insightLocale,
      nameOf: c => portfolioNameOf.get(c) ?? c,
    }),
    categoryPulses,
    competitors,
    pinnedCompetitors,
    overallTrend,
    sparklabsMentions,
    sparkLabsFundSummary,
    portfolioTop,
    portfolioTopPrevRangeLabel,
    portfolioTopHasEnoughPrevData,
    portfolioNegatives,
    portfolioPositives,
    toneArticles: sparklabsArticles.map(a => ({
      id: a.id,
      title: a.title,
      titleEn: a.titleEn, titleKo: a.titleKo,
      link: a.link,
      source: normalizeSource(a.source),
      pubDate: a.pubDate,
      tone: (a.tone ?? 'NEUTRAL') as string,
      riskFlag: a.riskFlag as string | null,
    })),
    lastCollectTime,
  };
}

// 매체별 노출 건수 + 톤 성향(긍정/중립/부정) — 톤 분석(toneArticles)과 정확히 같은 기사 집합에서
// 뽑아야 "매체별 합계"와 "톤 분석 총합"이 서로 어긋나지 않는다.
// (이전엔 "확정 26개 매체"만 표시했으나, 그 목록에 없는 매체가 실제로 상당수 기사를
// 다뤄서 — 특히 긍정 톤 기사 다수가 화이트리스트 밖 매체였음 — 총합이 맞지 않아 보이는
// 혼란을 낳았다. 정규화 후 병합, 노출 많은 순 정렬만 하고 매체 자체는 제한하지 않는다.)
function sourcesFromArticles(articles: { source: string; tone: string | null }[]) {
  const merged = new Map<string, { count: number; tones: { POSITIVE: number; NEUTRAL: number; NEGATIVE: number } }>();
  for (const a of articles) {
    const name = normalizeSource(a.source);
    const tone = (a.tone ?? 'NEUTRAL') as 'POSITIVE' | 'NEUTRAL' | 'NEGATIVE';
    let e = merged.get(name);
    if (!e) { e = { count: 0, tones: { POSITIVE: 0, NEUTRAL: 0, NEGATIVE: 0 } }; merged.set(name, e); }
    e.count += 1;
    e.tones[tone] = (e.tones[tone] ?? 0) + 1;
  }
  return Array.from(merged.entries())
    .map(([source, e]) => ({ source, count: e.count, tones: e.tones }))
    .sort((a, b) => b.count - a.count);
}


export default async function DashboardPage({ searchParams }: { searchParams: { from?: string; to?: string; company?: string; tab?: string; scope?: string; domain?: string; country?: string; exit?: string; ana?: string; sec?: string; pc?: string; dd?: string } }) {
  const tr = getT();
  const isEn = getLocale() === 'en';
  const locale: 'ko' | 'en' = isEn ? 'en' : 'ko';
  const intlLocale = isEn ? 'en-US' : 'ko-KR';
  const company = typeof searchParams.company === 'string' && searchParams.company ? searchParams.company : undefined;
  const scope = resolveScope(searchParams.scope);
  // 어느 나라를 볼 것인가 (?country=tw). 기본은 한국.
  const region: RegionId = resolveRegion(searchParams.country);
  // 그 국가에 없는 관점으로는 들어갈 수 없게 한다 — ?tab=competitor&country=tw 같은 URL을
  // 그대로 그리면 "대만" 탭 아래에 한국 업계 데이터가 뜬다. 수집 기사 DB는 국가 계층 밖이라 예외.
  const rawTab = resolveTab(searchParams.tab);
  let tab: TabId = isOutside(rawTab) ? rawTab : clampView(region, rawTab);
  // 대만 자사 언급은 기사가 얇다 — 1개월 창에는 0건이고 3개월에 4건, 전체 14건이다
  // (2026-09-08 실측. 기사가 6월 證交所·Google 협업 발표에 몰려 있다). 1개월만 두면
  // 탭이 항상 비어 보이므로 3개월까지는 고를 수 있게 남긴다. 1년은 여전히 감춘다 —
  // 그 위 구간은 수집 자체가 안 돼 있어 눌러도 늘어나지 않는다.
  const isTwSelf = region === 'tw' && tab === 'sparklabs';
  // 정책·지원사업 / 투자·펀드는 기본 7일(2026-10-28 소윤) — 3개월이면 공고·딜이 너무 많아 최근 것이 묻힌다.
  const range = resolveRange(searchParams, 3, rawTab === 'policy' || rawTab === 'fund' ? 7 : undefined);
  // 세션·권한을 데이터 조회보다 먼저 푼다 — loadDashboardData가 "어느 탭을, 어떤 화면으로
  // 그릴지"를 알아야 그 탭에 필요한 쿼리만 돌 수 있기 때문이다(2026-10-06 성능 작업).
  // 예전엔 데이터를 먼저 다 읽고 그 뒤에 tab을 포트폴리오사로 되돌렸다.
  const [session, sessionUser] = await Promise.all([getServerSession(authOptions), getSessionUser()]);
  // 미리보기 중이면(authz.ts PREVIEW_COOKIE) role 이 PORTFOLIO — 스크랩도 실제 포트폴리오사 계정처럼 닫는다.
  const canScrap = canScrapEmail(session?.user?.email ?? null) && sessionUser?.role !== 'PORTFOLIO';
  // 관리 화면(키워드·노이즈·검수) 권한 — 버튼 노출과 페이지 입장이 같은 조건을 봐야 한다(authz.ts canManage).
  const canManageContent = await canManage();
  const userId = (session?.user as any)?.id as string | undefined;
  // 헤더 배지 2개와 북마크 목록은 서로 의존하지 않는다 — 한 번에 읽는다(2026-10-06).
  // .catch(() => 0): NoiseReportRequest 테이블이 아직 DB에 반영 안 됐어도(prisma db push 전) 대시보드가
  // 죽지 않도록 방어 — 반영 전엔 그냥 0건으로 표시된다.
  const [pendingSuggestionCount, pendingReportCount, bookmarkRows] = await Promise.all([
    canManageContent ? prisma.noiseSuggestion.count({ where: { status: 'PENDING' } }) : 0,
    canManageContent ? prisma.noiseReportRequest.count({ where: { status: 'PENDING' } }).catch(() => 0) : 0,
    userId ? prisma.bookmark.findMany({ where: { userId }, select: { articleId: true } }) : [],
  ]);
  // 사내 계정(관리자·임직원)인가 — 북마크·노이즈 신고 요청은 쓰기라 사내만 한다.
  // (해당 API 도 requireInternal 로 막혀 있어, 버튼만 보이면 눌러도 실패한다.)
  const isStaffAccount = sessionUser?.role !== 'PORTFOLIO';
  // 공개 화면 — 사내가 아닌 로그인 사용자(포트폴리오사 등)는 모두 같은 화면을 본다(2026-10-07 소윤 결정).
  // Intra는 국가·관점 탭 없이 "스파크랩 직접 언급(한국·대만·글로벌벤처스) → 수집 기사 DB" 한 장이다.
  // 포트폴리오사 분석(위기·TOP15·피칭·긍부정 하이라이트)·펀드·KPI·업계 모니터링·시너지는 없다.
  // 사내 계정의 미리보기(authz.ts PREVIEW_COOKIE)도 여기서는 PORTFOLIO 로 들어온다.
  const portfolioView = !isStaffAccount;
  // 공개 화면은 기사 목록만 읽으면 된다(포트폴리오 분석 쿼리를 돌리지 않는다).
  if (portfolioView) tab = DB_TAB;
  const data = await loadDashboardData(range.from, range.to, company, range.isDefaultRange, categoryOfRegion(region), region, tab, portfolioView);
  // 공개 화면의 '어제 놓친 소식'은 없앴다(2026-10-26) — 번역 대상 목록 자리만 비워 둔다.
  const missedFamily: Awaited<ReturnType<typeof loadMissedNews>>[0] = [];
  // 관리 화면 링크는 canManageContent(위)로 — 들어갈 수 없는 사람에게 보이면
  // "보이는데 안 되는" 상태가 되고, 그게 아예 안 보이는 것보다 나쁘다.
  const canBookmark = !!userId && isStaffAccount;
  // 관리자는 즉시 처리(NoiseReportButton)가 있으니, 신고 "요청" 버튼은 로그인한 비관리자에게만.
  const canRequestReport = canBookmark && !canManageContent;
  const bookmarkedIds = new Set(bookmarkRows.map(b => b.articleId));
  const articlesWithBookmark = data.articles.map(a => ({ ...a, isBookmarked: bookmarkedIds.has(a.id) }));
  const companyArticlesWithBookmark = data.companyArticles.map(a => ({ ...a, isBookmarked: bookmarkedIds.has(a.id) }));

  // EN 화면이면 이 화면에 뜰 기사 제목을 영어로 채운다(Article.titleEn 캐시 — 두 번째부터는 LLM 호출 없음).
  // 군집화·검색 fallback은 계속 한국어 원문(title)을 쓰므로 묶음 결과가 달라지지 않는다.
  // KO 화면에서도 같은 일이 필요하다 — title은 "원문 그대로"라서 대만 기사는 중문이다.
  // ensureArticleKo가 원문이 한국어인 기사를 걸러내므로, 국내만 보는 화면에서는 호출이 0건이다.
  const translatableGroups = () => [
    articlesWithBookmark,
    missedFamily,
    companyArticlesWithBookmark,
    data.pitches,
    data.toneArticles,
    data.portfolioNegatives,
    data.portfolioPositives,
    data.crises.map(c => c.article),
    ...data.portfolioTop.map(t => t.recentArticles),
    ...data.competitors.map(c => c.articles),
    ...data.competitors.map(c => c.negatives),
  ];
  if (isEn) {
    await ensureArticleEnDeep(translatableGroups());
  } else {
    await ensureArticleKoDeep(translatableGroups());
  }
  // getKstNow()의 KST 값은 UTC 필드에 들어있으므로, toLocaleDateString도 timeZone: 'UTC'로
  // 읽어야 한다 — 안 그러면 실행 환경 시스템 시간대에 따라 다시 밀린다.
  const todayLabel = getKstNow().toLocaleDateString(intlLocale, { year: 'numeric', month: 'long', day: 'numeric', weekday: 'long', timeZone: 'UTC' });

  // 탭 링크: 현재 기간·회사 필터를 유지한 채 tab만 바꾼다.
  const tabHref = (t: TabId) => {
    // 기본 기간을 보고 있으면 날짜를 넘기지 않는다 — 탭마다 기본이 달라서(정책·투자 7일, 나머지 3개월) 그 탭의 기본으로 열리게.
    const params = new URLSearchParams(range.isDefaultRange ? { tab: t, scope } : { from: range.from, to: range.to, tab: t, scope });
    if (data.selectedCompany) params.set('company', data.selectedCompany);
    if (region !== 'kr') params.set('country', region);
    return `/dashboard?${params.toString()}`;
  };
  // ── 시너지 탭 데이터 ────────────────────────────────────────
  // 배치(scripts/build-synergy-pairs.ts)가 미리 계산해둔 것을 읽기만 한다 — LLM 호출 0회.
  // relation='none'은 감춘다(근거 없다고 판정된 조합).
  const includeExit = searchParams.exit === '1';
  const synergyHref = (withExit: boolean) => {
    const params = new URLSearchParams({ tab: SYNERGY_TAB, scope });
    if (withExit) params.set('exit', '1');
    if (region !== 'kr') params.set('country', region);
    return `/dashboard?${params.toString()}`;
  };
  const synergyRows: SynergyRow[] = tab === SYNERGY_TAB ? await loadSynergyRows(includeExit) : [];

  // 수집 기사 DB 링크 — 지금 보고 있는 기간(과 필요하면 회사 필터)을 그대로 들고 넘어간다.
  // 회사를 주면 DB 탭이 그 회사 기사만 펼쳐서 보여준다(selectedCompany = matchedKeyword).
  const dbHref = (company?: string) => {
    const params = new URLSearchParams({ from: range.from, to: range.to, tab: DB_TAB, scope });
    if (company) params.set('company', company);
    if (region !== 'kr') params.set('country', region);
    return `/dashboard?${params.toString()}`;
  };
  // 스코프 링크: Intra ↔ Inter 전환, 기간·탭 필터는 유지.
  const scopeHref = (s: ScopeId) => {
    const params = new URLSearchParams({ from: range.from, to: range.to, tab, scope: s });
    if (data.selectedCompany) params.set('company', data.selectedCompany);
    if (region !== 'kr') params.set('country', region);
    return `/dashboard?${params.toString()}`;
  };
  const activeScope = SCOPES.find(s => s.id === scope)!;
  // 지역 링크: 기간·스코프는 유지하고 회사 필터만 버린다(지역이 다르면 그 회사가 없다).
  // 관점(2단)은 그 국가에 있는 것만 유지한다 — 대만엔 업계 모니터링 탭이 없어서
  // 그대로 넘기면 빈 화면이 되고, DB 탭에서 국가를 누른 경우엔 그 국가의 첫 관점으로 들어간다.
  const regionHref = (r: RegionId) => {
    const params = new URLSearchParams({
      // 국가 탭을 누르면 항상 포트폴리오사부터 보여준다(2026-10-02 소윤 요청).
      from: range.from, to: range.to, tab: clampView(r, 'portfolio'), scope,
    });
    if (r !== 'kr') params.set('country', r);
    return `/dashboard?${params.toString()}`;
  };

  return (
    <>
      {/* 스코프 전환 — Intra(내부 생태계) / Inter(해외 트렌드).
          작은 텍스트 토글이던 것을 세그먼티드 컨트롤로 바꿨다(2026-09-08). 아이콘과 이름을
          위아래로 쌓고 활성 칸에만 색·그림자를 줘서, 지금 어느 화면인지가 한눈에 보이게 한다. */}
      {/* 공개 화면은 Intra/Inter 전환 없이 한 페이지(2026-10-26 소윤) — 전환 버튼을 그리지 않는다. */}
      {!portfolioView && <div className="mb-5">
        <div
          data-tour="scope-switch"
          className="inline-flex items-stretch gap-1 rounded-2xl border border-spark-border bg-spark-cream p-1 shadow-[inset_0_1px_2px_rgba(26,20,40,0.04)]"
        >
          {SCOPES.map(s => {
            const active = s.id === scope;
            const [icon, ...rest] = s.label.split(' ');
            const name = rest.join(' ');
            const activeCls = s.id === 'inter'
              ? 'bg-emerald-600 text-white shadow-[0_2px_8px_-2px_rgba(5,150,105,0.5)]'
              : 'bg-spark-purple text-white shadow-[0_2px_8px_-2px_rgba(80,70,229,0.5)]';
            return (
              <Link
                key={s.id}
                href={scopeHref(s.id)}
                aria-current={active ? 'page' : undefined}
                className={`group flex items-center gap-2.5 rounded-xl px-4 py-2 transition-all whitespace-nowrap ${
                  active ? activeCls : 'text-spark-muted hover:bg-white/70 hover:text-spark-ink-soft'
                }`}
              >
                <span className={`text-[17px] leading-none transition-transform ${active ? '' : 'grayscale opacity-60 group-hover:grayscale-0 group-hover:opacity-100'}`}>
                  {icon}
                </span>
                <span className="flex flex-col items-start leading-tight">
                  <span className="text-[14px] font-extrabold tracking-tight">{name}</span>
                  {/* 설명을 활성 칸 안에 넣어, 밖에 떠 있던 회색 한 줄을 없앤다. */}
                  <span className={`text-[10.5px] font-medium ${active ? 'text-white/75' : 'text-spark-muted/70'}`}>
                    {s.id === 'inter' ? tr('해외 트렌드') : tr('내부 생태계')}
                  </span>
                </span>
              </Link>
            );
          })}
        </div>
        <p className="mt-2 text-[11.5px] text-spark-muted">{tr(activeScope.desc)}</p>
      </div>}

      {/* 헤더(오늘 날짜 · 제목 · 스크랩함) — Intra/Inter 두 스코프에서 동일하게 보인다.
          Inter에도 같은 헤더를 두어 "지금 며칠 기준 화면인지"가 항상 같은 자리에 있게 한다. */}
      <div className="flex flex-wrap justify-between items-end gap-4 mb-5">
        <div>
          <div className={`text-[11px] font-semibold uppercase tracking-[0.18em] mb-1.5 ${scope === 'inter' ? 'text-emerald-600' : 'text-spark-purple'}`}>
            {scope === 'inter' ? 'Global Trend Intelligence' : 'Daily Media Intelligence'}
          </div>
          <h1 className="text-2xl sm:text-[28px] font-extrabold tracking-tight text-spark-ink leading-none">{todayLabel}</h1>
          {!portfolioView && <p className="text-[13px] text-spark-muted mt-2">
            {scope === 'inter' ? tr('{range} 해외 매체·논문 데이터 기준', { range: range.label }) : tr('{range} 데이터 기준', { range: range.label })}
            {data.lastCollectTime && (
              <span> · {tr('{time} 기준 수집', { time: data.lastCollectTime.toLocaleTimeString(intlLocale, { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Seoul' }) })}</span>
            )}
          </p>}
        </div>
        <div data-tour="header-actions" className="flex items-center gap-2">
          {/* 공개 화면은 튜토리얼을 제목 옆 오른쪽에 크게(보라색) — 처음 온 포트폴리오사가 바로 찾게(2026-10-26 소윤). */}
          {portfolioView && <DashboardTutorial publicView prominent />}
          {canScrap && !portfolioView && <Link href="/dashboard/scraps" className="rounded-lg border border-spark-border bg-white px-3 py-1.5 text-sm font-semibold text-spark-ink-soft hover:border-spark-purple/40 hover:text-spark-purple transition-colors whitespace-nowrap">⭐ {tr('스크랩함')}</Link>}
          {canScrap && !portfolioView && <Link href="/dashboard/deals" className="rounded-lg border border-spark-border bg-white px-3 py-1.5 text-sm font-semibold text-spark-ink-soft hover:border-spark-purple/40 hover:text-spark-purple transition-colors whitespace-nowrap">💰 {tr('투자 딜·펀드')}</Link>}
          {canBookmark && <Link href="/dashboard/bookmarks" className="rounded-lg border border-spark-border bg-white px-3 py-1.5 text-sm font-semibold text-spark-ink-soft hover:border-spark-purple/40 hover:text-spark-purple transition-colors whitespace-nowrap">🔖 {tr('내 북마크')}</Link>}
          {/* 구독 설정은 지금 숨김(digest.ts SHOW_SUBSCRIPTION_UI) — 다시 띄울 때 그 스위치만 켜면 된다. */}
          {!portfolioView && SHOW_SUBSCRIPTION_UI && <Link href="/dashboard/subscriptions" className="rounded-lg border border-spark-border bg-white px-3 py-1.5 text-sm font-semibold text-spark-ink-soft hover:border-spark-purple/40 hover:text-spark-purple transition-colors whitespace-nowrap">✉️ {tr('구독 설정')}</Link>}
          {canManageContent && !portfolioView && <Link href="/digest/review" className="rounded-lg border border-spark-border bg-white px-3 py-1.5 text-sm font-semibold text-spark-ink-soft hover:border-spark-purple/40 hover:text-spark-purple transition-colors whitespace-nowrap">📤 {tr('다이제스트 검수')}</Link>}
          {canManageContent && !portfolioView && <Link href="/dashboard/keywords" className="rounded-lg border border-spark-border bg-white px-3 py-1.5 text-sm font-semibold text-spark-ink-soft hover:border-spark-purple/40 hover:text-spark-purple transition-colors whitespace-nowrap">⚙️ {tr('키워드 관리')}</Link>}
          {canManageContent && !portfolioView && <Link href="/dashboard/briefing-stats" className="rounded-lg border border-spark-border bg-white px-3 py-1.5 text-sm font-semibold text-spark-ink-soft hover:border-spark-purple/40 hover:text-spark-purple transition-colors whitespace-nowrap">👀 {tr('SparkScope 본부별 참여 현황')}</Link>}
          {canManageContent && !portfolioView && <Link href="/dashboard/noise-suggestions" className="rounded-lg border border-spark-border bg-white px-3 py-1.5 text-sm font-semibold text-spark-ink-soft hover:border-spark-purple/40 hover:text-spark-purple transition-colors whitespace-nowrap">🔍 {tr('노이즈 제안')}{(pendingSuggestionCount + pendingReportCount) > 0 ? ` (${pendingSuggestionCount + pendingReportCount})` : ''}</Link>}
        </div>
      </div>

      {scope === 'inter' && !portfolioView ? (
        // 기간 선택은 InterPanel 안(국가 필터 바로 위)에서 렌더된다 — 기간·국가를 같이 고르고
        // '확인'을 눌러야 조회되는 흐름이라 두 컨트롤이 한 카드에 있어야 한다.
        <InterPanel from={range.from} to={range.to} min={MIN_DATE} max={fmt(getKstNow())} canScrap={canScrap && !portfolioView} portfolioView={portfolioView} />
      ) : portfolioView ? (
      // ── 공개 화면 Intra ── 오늘의 시그널 + 지금 핫한 키워드(AI) 한 장(2026-10-26 소윤).
      // 예전의 '어제 놓친 소식'만 이 패널로 바꿨다 — 아래 SparkLabs Family News(기사 DB)는 그대로. 이 패널은 Inter에서 옮겨 와 Inter에는 다시 두지 않는다.
      <>
        <div data-tour="today-signal" className="mb-8">
          <SignalBanner domain="ai" hidePortfolio />
        </div>

        <div data-tour="date-range" className="mb-6">
          <DateRangePicker
            key={`${range.from}_${range.to}`}
            from={range.from} to={range.to} min={MIN_DATE} max={fmt(getKstNow())}
            tab="portfolio"
          />
        </div>

        <SectionTitle title={`🗄️ SparkLabs Family News`} />
        <div data-tour="article-table" className="bg-white p-5 rounded-2xl border border-spark-border shadow-card mb-8">
          <FamilyNews
            articles={articlesWithBookmark.map(({ importance, tone, pitchScore, portfolioStatus, ...a }: any) => ({ ...a, importance: null, tone: null, pitchScore: null })) as any}
            canBookmark={canBookmark}
            emptyText={tr('{range} 내 기사가 없습니다.', { range: range.label })}
          />
        </div>

      </>
      ) : (
      <>
      {/* 섹션 탭 — 국가(1단) × 관점(2단) 2단 계층.
          1단 탭은 아래 흰 카드와 테두리로 이어 붙여(아래쪽 border 제거 + 카드 상단 모서리만
          둥글게) 소속이 눈에 보이게 한다.
          계층 밖 탭 둘은 2026-10-02에 자리를 나눴다 — 수집 기사 DB는 어느 화면에서나 쓰므로
          1단 줄 오른쪽 끝에 크게 두고, 한국 × 대만 시너지는 실제로 찾는 자리가 대만이라
          대만 탭의 2단 줄에서만 보여준다. 둘 다 색으로 "관점 탭이 아니다"를 표시한다. */}
      <nav data-tour="intra-tabs" className="mb-6" aria-label={tr('대시보드 섹션')}>
        <div className="flex flex-wrap items-stretch gap-2 sm:flex-nowrap">
          {/* 1단 — 국가 */}
          {REGIONS.map(r => {
            const active = !isOutside(tab) && r.id === region;
            return (
              <Link
                key={r.id}
                href={regionHref(r.id)}
                aria-current={active ? 'page' : undefined}
                className={`relative -mb-px rounded-t-xl border border-b-0 px-4 pt-2.5 pb-3 text-sm font-extrabold whitespace-nowrap transition-colors ${
                  active
                    ? `bg-white text-spark-ink shadow-[inset_0_3px_0_0] ${r.id === 'kr' ? 'shadow-rose-600' : 'shadow-emerald-700'} border-spark-border`
                    : 'bg-white/60 border-spark-border text-spark-muted hover:text-spark-ink-soft'
                }`}
              >
                {tr(REGION_LABEL[r.id])}
              </Link>
            );
          })}
          <span className="hidden flex-1 border-b border-spark-border sm:block" aria-hidden="true" />
          {/* 수집 기사 DB — 국가 계층 밖이지만 가장 자주 쓰는 원본 뷰라 1단 줄 오른쪽 끝에
              크게 둔다(2026-10-02 소윤 요청. 예전엔 아래 흰 카드 안에 작게 있었다). */}
          {!portfolioView && (
            <Link
              href={tabHref(DB_TAB)}
              aria-current={tab === DB_TAB ? 'page' : undefined}
              className={`self-end mb-1 rounded-xl border-2 px-5 py-2.5 text-[15px] font-extrabold whitespace-nowrap shadow-sm transition-colors ${
                tab === DB_TAB
                  ? 'bg-blue-600 border-blue-600 text-white'
                  : 'border-blue-500 bg-blue-50 text-blue-700 hover:bg-blue-100'
              }`}
            >
              {tr(DB_LABEL)}
            </Link>
          )}
        </div>

        {/* 흰 카드 — 왼쪽은 2단(관점), 오른쪽은 계층 밖 탭.
            계층 밖 탭을 보고 있을 때도 이 카드는 그린다(그 안에 버튼이 있으므로). */}
        <div className="rounded-b-xl rounded-tr-xl border border-spark-border bg-white px-4 py-3">
          <div className="flex flex-wrap items-center gap-y-2 gap-x-2">
            {/* 왼쪽 — 관점(2단). 계층 밖 탭일 때는 지금 보고 있는 화면을 한 줄로 알려준다. */}
            {isOutside(tab) ? (
              <span className="text-[12.5px] font-semibold text-spark-muted">
                {tab === SYNERGY_TAB
                  ? tr('양국 포트폴리오를 잇는 화면입니다 — 국가·기간 선택이 없습니다.')
                  : tr('한국·대만 기사가 한 통에 들어간 원본 데이터입니다.')}
              </span>
            ) : (
              REGION_VIEWS[region].filter(v => !(portfolioView && v === 'competitor')).map(v => {
                const active = v === tab;
                return (
                  <Link
                    key={v}
                    href={tabHref(v)}
                    aria-current={active ? 'page' : undefined}
                    className={`rounded-xl border px-3.5 py-1.5 text-[13px] font-bold whitespace-nowrap transition-colors ${
                      active
                        ? 'bg-spark-purple border-spark-purple text-white shadow-sm'
                        : 'bg-spark-subtle border-spark-border text-spark-ink-soft hover:border-spark-purple/40 hover:text-spark-purple'
                    }`}
                  >
                    {tr(VIEW_LABEL[region][v] ?? v)}
                  </Link>
                );
              })
            )}

            {/* 한국 × 대만 시너지 — 대만 탭에서만 보여준다(2026-10-02 소윤 요청).
                양국을 잇는 화면이라 어느 국가에도 속하지 않지만, 실제로 찾는 자리는
                대만 쪽이다. 색을 달리해 2단 관점 버튼과 구분한다. */}
            {region === 'tw' && !isOutside(tab) && !portfolioView && (
              <Link
                href={tabHref(SYNERGY_TAB)}
                className="rounded-xl border-2 border-violet-500 bg-violet-50 px-3.5 py-1.5 text-[13px] font-extrabold whitespace-nowrap text-violet-700 transition-colors hover:bg-violet-100"
              >
                {tr(SYNERGY_LABEL)}
              </Link>
            )}
            {tab === SYNERGY_TAB && (
              <span className="rounded-xl border-2 border-violet-600 bg-violet-600 px-3.5 py-1.5 text-[13px] font-extrabold whitespace-nowrap text-white shadow-sm">
                {tr(SYNERGY_LABEL)}
              </span>
            )}

          </div>

          {region === 'tw' && !isOutside(tab) && !portfolioView && (
            <p className="mt-2 text-[11px] text-spark-muted">
              {tr('대만 업계 모니터링은 감시 대상(AC·VC·업계 키워드)이 아직 전부 한국 기준이라 준비 중입니다.')}
            </p>
          )}
        </div>
      </nav>

      {/* 기간 선택 — 탭 바로 아래에 두어 어느 탭에서도 같은 자리에서 기간을 바꿀 수 있게 한다.
          지역 전환(한국/대만)은 예전엔 이 줄 오른쪽에 토글로 붙어 있었는데, 국가가 위의
          1단 탭으로 올라갔으므로 여기서는 뺀다(같은 축을 고르는 컨트롤이 두 군데 있으면
          어느 쪽이 이기는지 알 수 없다).
          country를 extraParams로 넘기는 것이 중요하다. 안 넘기면 기간을 바꾸는 순간
          country가 빠져 대만을 보다가 한국으로 튕긴다. */}
      {/* 시너지 탭은 기간과 무관하다 — 기사가 아니라 회사 사업설명으로 계산한 조합이라
          기간을 바꿔도 결과가 안 바뀐다. 있으면 바꿔도 안 변한다는 오해만 준다. */}
      {tab !== SYNERGY_TAB && (
      <div data-tour="date-range" className="mb-6">
        <DateRangePicker
          key={`${range.from}_${range.to}`}
          from={range.from} to={range.to} min={MIN_DATE} max={fmt(getKstNow())}
          company={data.selectedCompany} tab={tab}
          extraParams={region !== 'kr' ? { country: region } : undefined}
          presetLabels={isTwSelf ? ['7일', '1개월', '3개월'] : undefined}
        />
      </div>
      )}


      {/* 이슈 급증 배너 + KPI — 경쟁사·시너지 탭 제외 (시너지는 기사 집계와 무관) */}
      {/* 조건은 위 needKpi와 반드시 같아야 한다 — 한쪽만 고치면 빈 칸이 뜨거나 0이 찍힌다. */}
      {/* 스파크랩 탭에서는 그리지 않는다(2026-10-28 소윤) — 포트폴리오사 급증 배너·전체 KPI라 자사 화면과 맞지 않는다. */}
      {tab !== 'competitor' && tab !== SYNERGY_TAB && tab !== 'policy' && tab !== 'fund' && tab !== 'sparklabs' && (
        <>
          {/* 수집 기사 DB 화면에선 급증 배너를 그리지 않는다(2026-11-26 소윤) */}
          {data.spikes.length > 0 && !portfolioView && tab !== 'articles' && (
            <div data-tour="spike-banner" className="mb-6 space-y-2">
              {data.spikes.map(s => <SpikeBanner key={s.company} s={s} />)}
            </div>
          )}
          {tab === 'articles' && (data.categoryPulses.get('competitor') || data.categoryPulses.get('industry_trend')) && (
            <div className="mb-6 space-y-2">
              {data.categoryPulses.get('competitor') && (
                <CategoryPulseBanner label={tr('AC·VC')} line={data.categoryPulses.get('competitor')!} color="red" />
              )}
              {data.categoryPulses.get('industry_trend') && (
                <CategoryPulseBanner label={tr('스타트업계')} line={data.categoryPulses.get('industry_trend')!} color="amber" />
              )}
            </div>
          )}
          {!portfolioView && <div data-tour="kpi" className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
            <KpiCard label={tr('총 수집 기사')} value={data.kpi.total} hint={tr('선택한 기간 내 이 지사에서 수집된 기사 수 (노이즈 제외)')} />
            <KpiCard label={tr('스파크랩 직접 언급')} value={data.kpi.sparklabsCount} hint={tr("기사 제목에 '스파크랩'이 언급된 건수")} />
            <KpiCard label={tr('포트폴리오사 노출')} value={data.kpi.portfolioCount} hint={tr('스파크랩이 투자한 포트폴리오사가 언급된 기사 건수')} />
            <KpiCard label={tr('피칭 기회')} value={data.kpi.pitchCount} hint={tr('이 지사 기사 중 AI가 기획기사 피칭 가능성을 75점 이상으로 평가한 건수')} highlight />
          </div>}
        </>
      )}

      {/* ── 스파크랩 (가장 궁금한 정보) ── */}
      {tab === 'sparklabs' && <>
      <SectionTitle title={`🏢 ${tr('스파크랩')}`} sub={tr('우리 자사가 어디에, 어떤 논조로 보도되는가')} dbHref={portfolioView ? undefined : dbHref()} />
      <div className="flex flex-col gap-4 mb-8">
        <div data-tour="media-panel" className="bg-white p-5 rounded-2xl border border-spark-border shadow-card">
          <div className="font-bold mb-4">📰 {tr('매체별 노출 분포 (스파크랩)')} <InfoTip text={tr("선택 기간 동안 '스파크랩' 기사를 다룬 매체 분포입니다(주요 26개 매체 기준).\n어느 매체가 우리를 가장 많이 써주는지 보여줍니다.")} /></div>
          <MediaPanel data={data.sources} defaultCount={12} />
        </div>
        <div data-tour="tone-panel" className="bg-white p-5 rounded-2xl border border-spark-border shadow-card">
          <div className="font-bold mb-4">💬 {tr('톤 분석 (스파크랩)')} <InfoTip text={tr("'스파크랩' 기사의 긍정·중립·부정 논조 비율입니다. 각 논조의 기사 목록이 바로 아래에 표시됩니다.")} /></div>
          <ToneBreakdown articles={data.toneArticles as any} />
        </div>

        {/* 스파크랩 펀드 현황 — 한국 탭에만 그린다. 펀드 데이터가 한국 법인 기준이라
            대만·글로벌벤처스 탭에 그리면 한국 펀드를 그쪽 펀드인 것처럼 보여주게 된다.
            (글로벌벤처스는 그 자체가 별도 펀드라 더더욱 한국 펀드를 붙이면 안 된다.) */}
        {region === 'kr' && data.sparkLabsFundSummary && !portfolioView && (
          <div data-tour="fund-panel" className="bg-white p-5 rounded-2xl border border-spark-border shadow-card">
            <div className="font-bold mb-4">🏦 {tr('스파크랩 펀드 현황')}</div>
            <div className="flex flex-wrap gap-4 mb-4">
              <div className="flex flex-col items-center px-4 py-3 rounded-xl bg-spark-light-purple/40 min-w-[80px]">
                <span className="text-2xl font-extrabold text-spark-purple tabular-nums">{data.sparkLabsFundSummary.fundCount}</span>
                <span className="text-xs text-spark-muted mt-0.5">{tr('펀드 수')}</span>
              </div>
              {data.sparkLabsFundSummary.latestVintage && (
                <div className="flex flex-col items-center px-4 py-3 rounded-xl bg-spark-light-purple/40 min-w-[80px]">
                  <span className="text-2xl font-extrabold text-spark-purple tabular-nums">{data.sparkLabsFundSummary.latestVintage}</span>
                  <span className="text-xs text-spark-muted mt-0.5">{tr('최근 빈티지')}</span>
                </div>
              )}
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm border-collapse">
                <thead>
                  <tr className="border-b border-spark-border text-spark-muted text-left">
                    <th className="py-2 pr-4 font-semibold">{tr('펀드명')}</th>
                    <th className="py-2 pr-4 font-semibold text-right tabular-nums">{tr('빈티지')}</th>
                    <th className="py-2 pr-4 font-semibold">{tr('상태')}</th>
                    <th className="py-2 font-semibold text-right tabular-nums">{tr('만기 D-day')}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.sparkLabsFundSummary.funds.map((f, i) => {
                    const dday = f.maturityDate ? computeDday(f.maturityDate) : null;
                    return (
                      <tr key={i} className="border-b border-spark-border/50 last:border-0 hover:bg-spark-subtle">
                        <td className="py-2 pr-4 text-spark-ink">{f.name}</td>
                        <td className="py-2 pr-4 text-right tabular-nums text-spark-muted">{f.vintage ?? '—'}</td>
                        <td className="py-2 pr-4">
                          {f.status && (
                            <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${f.status === '운용 중' ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-500'}`}>
                              {tr(f.status)}
                            </span>
                          )}
                        </td>
                        <td className="py-2 text-right tabular-nums">
                          {dday !== null ? (
                            <span className={`font-semibold ${dday <= 0 ? 'text-red-500' : dday <= 180 ? 'text-amber-500' : 'text-indigo-500'}`}>
                              {dday <= 0 ? `D+${Math.abs(dday)}` : `D-${dday}`}
                            </span>
                          ) : '—'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
      </>}

      {/* ── 포트폴리오사 ── */}
      {tab === 'portfolio' && <>
      <SectionTitle title={`📊 ${tr('포트폴리오사')}`} sub={tr('어느 포트폴리오사가 활발히 노출되고, 부정 이슈는 없는가')} dbHref={portfolioView ? undefined : dbHref()} />

      {/* 실시간 위기 감지 — 위기 없을 땐 '정상' 상태를 명시해 기능이 살아있음을 표시 */}
      {!portfolioView && <div data-tour="crisis-panel" className="mb-6">
        <div className="flex items-center gap-2 mb-3">
          <span className="text-sm font-bold text-red-700">🚨 {tr('실시간 위기 감지')}</span>
          <InfoTip text={tr('최근 {days}일간 포트폴리오사별 부정 논조 기사(부정 키워드·부정 톤)를 모아, 2건 이상 급증한 회사를 감지합니다.\n원인은 AI가 실제 기사 제목에서 요약합니다.', { days: CRISIS_WINDOW_DAYS })} />
        </div>
        <CrisisPanel crises={data.crises} overview={data.crisisOverview} windowDays={CRISIS_WINDOW_DAYS} summaryThreshold={CRISIS_SUMMARY_THRESHOLD} />
      </div>}

      {/* 긍정·부정 나란히 (대비가 한눈에) */}
      <div data-tour="pos-neg" className="grid grid-cols-1 lg:grid-cols-2 gap-4 mb-4">
        <PortfolioPositives items={data.portfolioPositives} rangeLabel={range.label} locale={locale} dbHref={portfolioView ? undefined : dbHref()} />
        <PortfolioNegatives items={portfolioView ? data.portfolioNegatives.map(a => ({ ...a, riskFlag: null })) : data.portfolioNegatives} rangeLabel={range.label} locale={locale} dbHref={portfolioView ? undefined : dbHref()} />
      </div>

      {/* 포트폴리오 TOP15 → 기획기사 피칭 (위아래 배치)
          2026-09-07엔 대만에서 이 카드를 숨겼다 — pitchScore가 국내 기사 분석 파이프라인
          기준이라 대만 기사엔 사실상 안 붙어 빈 카드만 남았기 때문. 지금은 그 전제가
          깨졌다: 대만 포트폴리오 기사 143건 전부 pitchScore가 붙어 있고 75점 이상만
          112건이다(2026-09-22 실측). 분석 파이프라인이 그사이 대만까지 커버하게 됐다.
          카테고리를 안 가르던 쿼리도 같이 고쳤으므로 이제 대만 탭엔 대만 기사가 뜬다. */}
      {portfolioView ? (
        <div data-tour="article-table" className="bg-white p-5 rounded-2xl border border-spark-border shadow-card mt-6 mb-8">
          <div className="mb-4">
            <div className="font-bold">🗄️ {tr('수집 기사 DB')}</div>
            <div className="text-xs text-gray-500 mt-0.5">{tr('{range} · 분류·검색·정렬로 탐색', { range: range.label })}</div>
          </div>
          <ArticleListView
            hideCounts
            articles={articlesWithBookmark.map(({ importance, tone, pitchScore, portfolioStatus, ...a }: any) => ({ ...a, importance: null, tone: null, pitchScore: null })) as any}
            canBookmark={canBookmark}
            showSearch={true}
            showCategory={true}
            showPitchColumn={false}
            showInternal={false}
            csvName={tr('최근수집기사')}
            emptyText={tr('{range} 내 기사가 없습니다.', { range: range.label })}
          />
        </div>
      ) : (
      <div className="grid grid-cols-1 gap-4 mb-8">
        <div data-tour="top15" className="relative">
          <div className="absolute right-5 top-5 z-10"><DbLink href={dbHref()} label="전체 기사" /></div>
          <PortfolioTopList items={data.portfolioTop} rangeLabel={range.label} prevRangeLabel={data.portfolioTopPrevRangeLabel} showChange={data.portfolioTopHasEnoughPrevData} />
        </div>
        <div data-tour="pitch" className="bg-white p-5 rounded-2xl border border-spark-border shadow-card">
          <div className="font-bold mb-3">🎯 {tr('기획기사 피칭')} <InfoTip text={tr("AI가 각 기사를 0~100점으로 평가한 '기획기사 피칭 점수'입니다.\n이 주제로 우리 포트폴리오사를 엮어 기획기사를 제안하면 성사 가능성이 높은 기사를 뜻합니다.\n· 60점 이상: 아래 목록에 표시\n· 75점 이상: 상단 '피칭 기회' 지표에 집계")} /></div>
          {data.pitches.length > 0 ? (
            <div className="space-y-3">
              {data.pitches.slice(0, 5).map(p => (
                <div key={p.id} className="p-3 bg-gradient-to-br from-amber-50 to-amber-100 border-l-4 border-amber-500 rounded-r-lg">
                  <div className="flex items-center gap-2 mb-1 min-w-0">
                    <div className="text-sm font-bold text-amber-900 flex-1 min-w-0 truncate">{(isEn ? p.pitchTopicEn : null) || p.pitchTopic || p.matchedKeyword}</div>
                    <div className="text-xs px-2 py-0.5 bg-amber-500 text-white rounded-full font-bold flex-shrink-0 whitespace-nowrap">{tr('{n}점', { n: p.pitchScore ?? 0 })}</div>
                  </div>
                  <div className="text-xs text-amber-800 truncate">{articleTitle(p, locale)}</div>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-sm text-gray-400">{tr('{range} 내 피칭 기회 (60점 이상) 없음', { range: range.label })}</p>
          )}
        </div>
      </div>
      )}
      </>}

      {/* 경쟁사 모니터링 — Tier1 직접 경쟁 액셀러레이터 언급량·최근 이슈 */}
      {tab === 'competitor' && (
        <div data-tour="competitor-panel" className="mb-6">
          <div className="mb-3 flex justify-end"><DbLink href={dbHref()} /></div>
          <CompetitorPanel
            competitors={data.competitors}
            cardCompetitors={data.pinnedCompetitors}
            sparklabsMentions={data.sparklabsMentions}
            rangeLabel={range.label}
            overallTrend={data.overallTrend}
          />
          <IndustryCuratedList items={data.industryCurated as any} rangeLabel={range.label} />
        </div>
      )}

      {/* ── 한국 × 대만 시너지 ── 국가 계층 밖. 배치가 미리 계산한 조합을 읽기만 한다. */}
      {tab === SYNERGY_TAB && (
        <div className="mb-6">
          <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-[17px] font-extrabold tracking-tight text-spark-ink">
                🤝 {tr('한국 × 대만 포트폴리오 시너지')}
              </h2>
              <p className="mt-1 max-w-[70ch] text-xs text-spark-muted">
                {tr('같은 주제에서 양국 포트폴리오사를 나란히 세워, 행사·기획에 같이 부를 조합을 찾습니다. 조합을 누르면 근거와 협업 형식이 펼쳐집니다.')}
              </p>
            </div>
            {/* Exit 포함 토글 — 기본은 ACTIVE만. Exit사는 연사·멘토로 부르기 좋다. */}
            <Link
              href={synergyHref(!includeExit)}
              className={`shrink-0 rounded-lg border px-3 py-1.5 text-[12px] font-bold transition-colors ${
                includeExit
                  ? 'border-spark-purple bg-spark-purple text-white'
                  : 'border-spark-border bg-white text-spark-ink-soft hover:border-spark-purple hover:text-spark-purple'
              }`}
            >
              {includeExit ? tr('✓ Exit 포함') : tr('Exit 포함')}
            </Link>
          </div>
          <SynergyBoard rows={synergyRows} hasExitRows={!includeExit} />
        </div>
      )}

      {/* 기사 테이블 — 기간/포트폴리오사 필터 + 정렬 + CSV */}
      {/* 오늘의 큐레이션 — 표 위에 얹는 읽기용 요약. 펼치기가 있어 클라이언트 컴포넌트로 뺐다.
          오늘치가 아직 없으면(크론은 평일 10:10) 가장 최근 발행일을 대신 보여준다 —
          빈 칸을 띄우면 "수집이 멈췄나" 하고 헷갈린다. 날짜를 머리말에 적어 구분한다. */}
      {/* 정책·지원사업 / 투자·펀드 — 조회 기간의 기사를 날짜별로. 원본 표는 2026-10-28 뺐다(소윤). */}
      {/* 투자·펀드 분석 — 기사 목록 위에 투자 유치(어느 단계·분야, 누가 쓰나) / 펀드 결성(얼마·어느 하우스·어디 돈)을
          한눈에(2026-11-26 소윤). 기본은 펀드 결성(11-26 소윤), ?ana=round 투자 유치, ?ana=match 포폴 매칭. 사내 화면만. */}
      {tab === 'fund' && !portfolioView && (() => {
        const ana = searchParams.ana === 'round' || searchParams.ana === 'match' ? searchParams.ana : 'fund';
        const hrefFor = (a: string) => {
          const q = new URLSearchParams(Object.entries(searchParams).filter(([, v]) => typeof v === 'string') as [string, string][]);
          q.set('ana', a); q.delete('sec'); q.delete('pc'); q.delete('dd');
          return `/dashboard?${q.toString()}`;
        };
        // 그래프를 누르면 그 아래 펼치기(?dd=조건 JSON). null이면 접기.
        const drill = parseDrill(searchParams.dd);
        const ddHref = (f: DealFilter | null) => {
          const q = new URLSearchParams(Object.entries(searchParams).filter(([, v]) => typeof v === 'string') as [string, string][]);
          q.set('ana', ana); if (f) q.set('dd', JSON.stringify(f)); else q.delete('dd');
          return `/dashboard?${q.toString()}`;
        };
        // 포폴 매칭 안에서 분야·회사 고르기 — 나머지 조건은 그대로 둔다.
        const matchHref = (p: { sec?: string; pc?: string }) => {
          const q = new URLSearchParams(Object.entries(searchParams).filter(([, v]) => typeof v === 'string') as [string, string][]);
          q.set('ana', 'match'); q.delete('sec'); q.delete('pc');
          if (p.sec) q.set('sec', p.sec); if (p.pc) q.set('pc', p.pc);
          return `/dashboard?${q.toString()}`;
        };
        return (
          <>
            {/* 섹션마다 따로 흘려보낸다 — AI 요약·분석이 끝날 때까지 화면 전체가 멈추지 않게(2026-11-26) */}
            <Suspense fallback={<SectionSkeleton h="h-40" />}><InsightSection t={tr} userEmail={sessionUser?.email ?? null} /></Suspense>
            <div className="mb-2 flex flex-wrap gap-1.5">
              {[{ id: 'fund', label: '📊 펀드 결성 분석' }, { id: 'round', label: '📈 투자 유치 분석' }, { id: 'match', label: '🤝 포폴 매칭' }].map(x => (
                <Link key={x.id} href={hrefFor(x.id)} scroll={false}
                  className={`rounded-lg border px-3 py-1.5 text-[13px] font-bold transition-colors ${ana === x.id ? 'border-spark-purple bg-spark-purple text-white' : 'border-spark-border bg-white text-spark-ink-soft hover:border-spark-purple/40 hover:text-spark-purple'}`}>
                  {tr(x.label)}
                </Link>
              ))}
              <Link href="/dashboard/funds" className="ml-auto rounded-lg border border-spark-purple bg-white px-3 py-1.5 text-[13px] font-bold text-spark-purple transition-colors hover:bg-spark-light-purple">
                {tr('투자 가능한 펀드 찾기')}
              </Link>
            </div>
            <Suspense key={`${ana}|${searchParams.sec ?? ''}|${searchParams.pc ?? ''}|${searchParams.dd ?? ''}`} fallback={<SectionSkeleton h="h-96" />}>
              {ana === 'fund' ? <FundSection t={tr} dd={drill} ddHref={ddHref} /> : ana === 'match' ? <MatchSection t={tr} sec={searchParams.sec} pc={searchParams.pc} hrefFor={matchHref} /> : <DealSection t={tr} dd={drill} ddHref={ddHref} />}
            </Suspense>
          </>
        );
      })()}
      {/* 투자·펀드 탭은 분석·딜 표로 대신하고 기사 목록은 뺐다(2026-11-26 소윤). 정책·지원사업은 그대로. */}
      {tab === 'policy' && (
        <CuratedFeed kind={tab} items={data.policyArticles as any} roundups={data.weeklyRoundups as any} rangeLabel={range.label} />
      )}

      {tab === 'articles' &&
      <div data-tour="article-table" className="bg-white p-5 rounded-2xl border border-spark-border shadow-card">
        <div className="mb-4">
          <div className="flex flex-wrap justify-between items-start gap-3">
            <div>
              <div className="font-bold">📋 {data.selectedCompanyName ? tr('{company} 기사', { company: data.selectedCompanyName }) : tr('최근 수집 기사')}</div>
              <div className="text-xs text-gray-500 mt-0.5">
                {data.selectedCompanyName
                  ? tr('{range} · 이 회사 기사 전체 {n}건', { range: range.label, n: data.companyArticles.length })
                  : tr('{range} · 최신 상위 {n}건 · 분류·검색·정렬로 탐색', { range: range.label, n: data.articles.length })}
              </div>
            </div>
            <PortfolioFilter companies={data.portfolioNames} selected={data.selectedCompany} from={range.from} to={range.to} tab={tab} />
          </div>
          {/* 이 자리에서 바로 기간을 바꿀 수 있게 (맨 위로 안 올라가도 됨) */}
          <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-spark-border/60 pt-3">
            <span className="text-xs font-semibold text-gray-500 whitespace-nowrap">📅 {tr('기간')}</span>
            <DateRangePicker key={`${range.from}_${range.to}`} from={range.from} to={range.to} min={MIN_DATE} max={fmt(getKstNow())} company={data.selectedCompany} tab={tab} />
          </div>
        </div>
        {data.selectedCompany ? (
          <ArticleListView
            articles={companyArticlesWithBookmark as any}
            canScrap={canScrap}
            canBookmark={canBookmark}
            canReport={canManageContent}
            canRequestReport={canRequestReport}
            showSearch={false}
            csvName={data.selectedCompanyName ?? tr('포트폴리오사')}
            emptyText={tr('{range} 내 {company} 기사가 없습니다.', { range: range.label, company: data.selectedCompanyName ?? '' })}
          />
        ) : (
          <ArticleListView
            articles={articlesWithBookmark as any}
            canScrap={canScrap}
            canBookmark={canBookmark}
            canReport={canManageContent}
            canRequestReport={canRequestReport}
            showSearch={true}
            showCategory={true}
            csvName={tr('최근수집기사')}
            emptyText={tr('{range} 내 기사가 없습니다.', { range: range.label })}
          />
        )}
      </div>
      }
      </>
      )}
    </>
  );
}

function SpikeBanner({ s }: { s: SpikeCard }) {
  const tr = getT();
  return (
    <div className="rounded-xl border-l-4 border-spark-purple bg-spark-light-purple/40 p-3 flex items-center gap-2">
      <span className="text-lg">📈</span>
      <span className="text-sm font-semibold text-gray-800">{s.message}</span>
      <span className="text-xs text-gray-500">{tr('(최근 3일 {n}건)', { n: s.recentCount })}</span>
    </div>
  );
}

// AC·VC/스타트업계 "지금 흐름" 한 줄 — "최근 수집 기사" 탭의 카테고리 배지 색(AC·VC=red, 스타트업계=amber)과 통일.
function CategoryPulseBanner({ label, line, color }: { label: string; line: string; color: 'red' | 'amber' }) {
  const cls = color === 'red'
    ? 'border-red-500 bg-red-50 text-red-700'
    : 'border-amber-500 bg-amber-50 text-amber-700';
  return (
    <div className={`rounded-xl border-l-4 p-3 flex items-center gap-2 ${cls.split(' ').slice(0, 2).join(' ')}`}>
      <span className="text-lg">📊</span>
      <span className={`text-xs font-bold flex-shrink-0 ${cls.split(' ')[2]}`}>{label}</span>
      <span className="text-sm font-semibold text-gray-800">{line}</span>
    </div>
  );
}

function computeDday(maturityDateIso: string): number | null {
  if (maturityDateIso.startsWith('9999') || maturityDateIso.startsWith('2099')) return null; // 만기 미정 placeholder
  const mat = new Date(maturityDateIso);
  mat.setHours(0, 0, 0, 0);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return Math.ceil((mat.getTime() - today.getTime()) / 86400000);
}

/**
 * 이 패널의 기사들을 "수집 기사 DB"에서 이어서 보게 하는 링크.
 *
 * 각 탭은 목적에 맞게 추린 화면이라 3~15건만 보여준다. 그 뒤에 있는 전체 기사는 DB 탭에만
 * 있으므로(분류·검색·정렬·CSV), 추려 보다가 원본으로 내려갈 길을 각 패널에 열어둔다.
 */
function DbLink({ href, label }: { href: string; label?: string }) {
  const tr = getT();
  return (
    <Link
      href={href}
      className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1 text-[11px] font-bold text-blue-700 transition-colors hover:border-blue-400 hover:bg-blue-100 whitespace-nowrap"
    >
      🗄️ {tr(label ?? '수집 기사 DB에서 보기')} →
    </Link>
  );
}

type MissedItem = { id: string; title: string; titleKo?: string | null; titleEn?: string | null; link: string; source: string; pubDate: Date; tag: string; mediaCount: number };

/**
 * 공개 화면 '어제 놓친 소식' — 어제(KST) 나온 스파크랩·포트폴리오사 기사와 해외 AI 트렌드 기사.
 * 같은 소식을 여러 매체가 쓴 건 한 건으로 묶고(cluster.ts), 많이 다룬 순으로 세운다 —
 * 맨 위 한 건이 "가장 많이 보도된 소식"이다. 새로 계산하는 AI 호출은 없다.
 */
async function loadMissedNews(): Promise<[MissedItem[], MissedItem[]]> {
  const now = getKstNow();
  const y = new Date(now.getTime() - 86400000).toISOString().slice(0, 10);
  // getKstNow()는 UTC 필드에 KST 벽시계를 담고 있으므로 날짜만 떼어 KST 시각으로 다시 만든다.
  const since = new Date(`${y}T00:00:00+09:00`);
  const until = new Date(`${y}T23:59:59+09:00`);
  const [family, inter] = await Promise.all([
    prisma.article.findMany({
      where: {
        pubDate: { gte: since, lte: until }, isNoise: false,
        OR: [{ category: 'sparklabs_self' }, { category: { startsWith: 'portfolio_company' } }],
      },
      orderBy: [{ priorityScore: 'desc' }, { pubDate: 'desc' }],
      take: 120,
      select: { id: true, title: true, titleKo: true, titleEn: true, link: true, source: true, pubDate: true, category: true, matchedKeyword: true },
    }),
    prisma.interNewsVerdict.findMany({
      where: { relevant: true, domain: 'ai', news: { publishedAt: { gte: since, lte: until } } },
      orderBy: { news: { publishedAt: 'desc' } },
      take: 120,
      select: { id: true, titleKo: true, news: { select: { title: true, url: true, source: true, publishedAt: true } } },
    }),
  ]);
  // 묶은 뒤 "몇 개 매체가 다뤘나" 순. 동률이면 원래 순서(국내는 중요도, 해외는 최신) 유지.
  const rank = <T extends { id: string; title: string; source: string; pubDate: Date }>(rows: T[]) =>
    clusterArticles(rows as any[], { maxDateDiffDays: 2 })
      .map((c, i) => ({ c, i, n: new Set([c.rep, ...c.others].map((x: any) => normalizeSource(x.source))).size }))
      .sort((a, b) => b.n - a.n || a.i - b.i)
      .slice(0, 6)
      .map(({ c, n }) => ({ rep: c.rep as T, n }));
  const famRows = family.map(a => ({ ...a, pubDate: a.pubDate as Date }));
  const interRows = inter.map(v => ({ id: v.id, title: v.titleKo || v.news.title, link: v.news.url, source: v.news.source, pubDate: v.news.publishedAt }));
  return [
    rank(famRows).map(({ rep, n }) => ({ ...rep, mediaCount: n, tag: rep.category === 'sparklabs_self' ? '스파크랩' : rep.matchedKeyword })),
    rank(interRows).map(({ rep, n }) => ({ ...rep, mediaCount: n, tag: 'AI' })),
  ];
}

function MissedNewsCard({ title, items, empty, accent }: { title: string; items: MissedItem[]; empty: string; accent: 'purple' | 'emerald' }) {
  const tr = getT();
  const locale = getLocale() === 'en' ? 'en' : 'ko';
  const tone = accent === 'purple'
    ? { ring: 'border-spark-purple/40', chip: 'bg-spark-light-purple text-spark-purple', hover: 'hover:text-spark-purple' }
    : { ring: 'border-emerald-300', chip: 'bg-emerald-50 text-emerald-700', hover: 'hover:text-emerald-700' };
  const md = (d: Date) => `${new Date(d).getMonth() + 1}.${new Date(d).getDate()}`;
  const [hero, ...rest] = items;
  return (
    <div className="flex flex-col bg-white p-5 rounded-2xl border border-spark-border shadow-card">
      <div className="text-[15px] font-extrabold mb-3">{title}</div>
      {!hero ? (
        <p className="py-10 text-center text-sm text-spark-muted">{empty}</p>
      ) : (
        <>
          {/* 맨 위 — 가장 많은 매체가 다룬 소식 */}
          <a href={safeArticleHref(hero.link, hero.title, hero.source)} target="_blank" rel="noopener noreferrer"
            className={`group block rounded-xl border-[1.5px] ${tone.ring} border-l-4 px-4 py-3.5 mb-3`}>
            <div className="flex flex-wrap items-center gap-1.5 mb-1.5 text-[12px]">
              <span className={`rounded-md px-1.5 py-0.5 font-bold ${tone.chip}`}>{tr(hero.tag)}</span>
              {hero.mediaCount > 1
                ? <span className="font-bold text-red-500">🔥 {tr('{n}개 매체가 함께 보도', { n: hero.mediaCount })}</span>
                : <span className="font-bold text-red-500">🔥 {tr('가장 주목받은 소식')}</span>}
              <span className="ml-auto text-spark-muted tabular-nums">{tr(hero.source)} · {md(hero.pubDate)}</span>
            </div>
            <div className={`text-[18px] font-extrabold leading-snug text-spark-ink ${tone.hover}`}>{articleTitle(hero as any, locale)}</div>
          </a>
          {/* 나머지 */}
          <ul className="divide-y divide-spark-border">
            {rest.map(a => (
              <li key={a.id}>
                <a href={safeArticleHref(a.link, a.title, a.source)} target="_blank" rel="noopener noreferrer" className="group block py-2.5">
                  <div className={`text-[15px] font-bold leading-snug text-spark-ink line-clamp-2 ${tone.hover}`}>{articleTitle(a as any, locale)}</div>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[12px] text-spark-muted">
                    <span className={`rounded px-1.5 py-px font-semibold ${tone.chip}`}>{tr(a.tag)}</span>
                    <span>{tr(a.source)} · {md(a.pubDate)}</span>
                    {a.mediaCount > 1 && <span className="font-semibold text-red-500">+{a.mediaCount - 1}{tr('개 매체')}</span>}
                  </div>
                </a>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function SectionTitle({ title, sub, dbHref }: { title: string; sub?: string; dbHref?: string }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mb-4 mt-4">
      <div className="flex items-center gap-2.5">
        <span className="w-1 h-4 rounded-full bg-spark-purple" />
        <h2 className="text-[17px] font-extrabold tracking-tight text-spark-ink">{title}</h2>
      </div>
      {sub && <span className="text-xs text-spark-muted">{sub}</span>}
      {dbHref && <span className="ml-auto"><DbLink href={dbHref} /></span>}
    </div>
  );
}

function PortfolioPositives({ items, rangeLabel, locale, dbHref }: { items: { id?: string; company: string; title: string; titleEn?: string | null; titleKo?: string | null; source: string; pubDate: Date; link: string; mediaCount?: number }[]; rangeLabel: string; locale: 'ko' | 'en'; dbHref?: string }) {
  const tr = getT();
  return (
    <div className="bg-white p-5 rounded-2xl border border-spark-border shadow-card">
      <div className="flex items-start justify-between gap-2">
      <div className="font-bold mb-1">✨ {tr('포트폴리오 긍정 하이라이트')} <InfoTip text={tr('{range} 동안 포트폴리오사의 긍정 논조(투자유치·상장·수상·파트너십 등) 기사 중, 여러 매체가 다룬 순으로 TOP 3.', { range: rangeLabel })} /></div>
      {dbHref && <DbLink href={dbHref} label="전체 기사" />}
      </div>
      <div className="text-xs text-spark-muted mb-4">{tr('{range} · 매체 노출 많은 순 TOP {n}', { range: rangeLabel, n: items.length })}</div>
      {items.length > 0 ? (
        <div className="space-y-2 max-h-80 overflow-y-auto scroll-slim pr-1">
          {items.map((a, i) => {
            const d = new Date(a.pubDate);
            return (
              <a key={i} href={safeArticleHref(a.link, a.title, a.source)} target="_blank" rel="noopener noreferrer" className="block rounded-lg border border-emerald-100 bg-emerald-50/50 p-2.5 hover:bg-emerald-50 transition-colors">
                <div className="flex items-center gap-2 mb-0.5 flex-wrap">
                  <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-emerald-100 text-emerald-700 font-bold whitespace-nowrap">{a.company}</span>
                  {a.mediaCount && a.mediaCount > 1 ? <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-emerald-600/10 text-emerald-700 font-semibold whitespace-nowrap">{tr('{n}개 매체', { n: a.mediaCount ?? 0 })}</span> : null}
                  <span className="text-[10px] text-spark-muted">{tr(a.source)} · {d.getMonth() + 1}.{d.getDate()}</span>
                </div>
                <div className="text-xs text-spark-ink leading-snug line-clamp-2">{articleTitle(a, locale)}</div>
              </a>
            );
          })}
        </div>
      ) : (
        <div className="rounded-lg border border-dashed border-spark-border bg-spark-subtle px-4 py-12 text-center text-sm text-spark-muted">{tr('{range} 내 포트폴리오 긍정 기사가 아직 없습니다.', { range: rangeLabel })}</div>
      )}
    </div>
  );
}

function PortfolioNegatives({ items, rangeLabel, locale, dbHref }: { items: { id?: string; company: string; title: string; titleEn?: string | null; titleKo?: string | null; source: string; pubDate: Date; link: string; mediaCount?: number; riskFlag?: string | null }[]; rangeLabel: string; locale: 'ko' | 'en'; dbHref?: string }) {
  const tr = getT();
  return (
    <div className="bg-white p-5 rounded-2xl border border-spark-border shadow-card">
      <div className="flex items-start justify-between gap-2">
      <div className="font-bold mb-1">⚠️ {tr('포트폴리오 부정 기사')} <InfoTip text={tr('{range} 동안 포트폴리오사 부정 논조 기사 중, 여러 매체가 다룬 순으로 TOP 3.', { range: rangeLabel })} /></div>
      {dbHref && <DbLink href={dbHref} label="전체 기사" />}
      </div>
      <div className="text-xs text-gray-500 mb-4">{tr('{range} · 매체 노출 많은 순 TOP {n}', { range: rangeLabel, n: items.length })}</div>
      {items.length > 0 ? (
        <div className="space-y-2 max-h-80 overflow-y-auto pr-1 scroll-slim">
          {items.map((a, i) => {
            const d = new Date(a.pubDate);
            return (
              <a key={i} href={safeArticleHref(a.link, a.title, a.source)} target="_blank" rel="noopener noreferrer" className="block rounded-lg border border-red-100 bg-red-50/50 p-2.5 hover:bg-red-50">
                <div className="flex items-center gap-2 mb-0.5 flex-wrap">
                  <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-red-100 text-red-700 font-bold whitespace-nowrap">{a.company}</span>
                  {a.riskFlag && RISK_FLAGS[a.riskFlag] && (
                    <span className={`text-[9px] px-1.5 py-0.5 rounded font-semibold whitespace-nowrap ${RISK_FLAGS[a.riskFlag].cls}`}>
                      {tr(RISK_FLAGS[a.riskFlag].label)}
                    </span>
                  )}
                  {a.mediaCount && a.mediaCount > 1 ? <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-red-600/10 text-red-700 font-semibold whitespace-nowrap">{tr('{n}개 매체', { n: a.mediaCount ?? 0 })}</span> : null}
                  <span className="text-[10px] text-gray-400">{tr(a.source)} · {d.getMonth() + 1}.{d.getDate()}</span>
                </div>
                <div className="text-xs text-gray-800 leading-snug line-clamp-2">{articleTitle(a, locale)}</div>
              </a>
            );
          })}
        </div>
      ) : (
        <div className="rounded-lg border border-green-200 bg-green-50 px-4 py-8 text-center text-sm text-green-800">🟢 {tr('{range} 내 포트폴리오 부정 기사가 없습니다.', { range: rangeLabel })}</div>
      )}
    </div>
  );
}

function InfoTip({ text }: { text: string }) {
  return (
    <span className="relative inline-flex group align-middle" title={text}>
      <span className="text-[11px] cursor-help select-none">🔍</span>
      <span className="pointer-events-none absolute left-0 top-full z-30 mt-1 w-72 whitespace-pre-line rounded-lg bg-gray-900 px-3 py-2 text-xs font-normal leading-relaxed text-white opacity-0 shadow-lg transition-opacity duration-150 group-hover:opacity-100">
        {text}
      </span>
    </span>
  );
}

function KpiCard({ label, value, hint, note, delta, highlight }: { label: string; value: number | string; hint?: string; note?: string; delta?: number; highlight?: boolean }) {
  return (
    <div className={`relative group bg-white p-5 rounded-2xl border shadow-card transition-colors ${highlight ? 'border-spark-purple/25' : 'border-spark-border'}`} title={hint}>
      {highlight && <span className="absolute left-0 top-5 bottom-5 w-[3px] rounded-full bg-spark-purple" />}
      <div className="flex items-center gap-1">
        <div className="text-[11px] font-semibold uppercase tracking-wider text-spark-muted">{label}</div>
        {hint && <span className="text-[10px] cursor-help select-none opacity-50 group-hover:opacity-100 transition-opacity">🔍</span>}
      </div>
      <div className="mt-2.5 flex items-baseline gap-2">
        <div className={`text-[30px] leading-none font-extrabold tracking-tight tabular-nums ${highlight ? 'text-spark-purple' : 'text-spark-ink'}`}>{value}</div>
        {typeof delta === 'number' && delta !== 0 && (
          <span className={`text-xs font-semibold tabular-nums ${delta > 0 ? 'text-emerald-600' : 'text-red-500'}`}>
            {delta > 0 ? '▲' : '▼'}{Math.abs(delta)}%p
          </span>
        )}
      </div>
      {note && <div className="mt-1.5 text-[10px] text-spark-muted">{note}</div>}
      {hint && (
        <div className="pointer-events-none absolute left-3 right-3 top-full z-20 mt-1 whitespace-pre-line rounded-lg bg-gray-900 px-3 py-2 text-xs leading-relaxed text-white opacity-0 shadow-lg transition-opacity duration-150 group-hover:opacity-100">
          {hint}
        </div>
      )}
    </div>
  );
}

function ToneBars({ tones }: { tones: { tone: string; count: number }[] }) {
  const tr = getT();
  const map = new Map(tones.map(t => [t.tone, t.count]));
  const positive = map.get('POSITIVE') ?? 0;
  const neutral = map.get('NEUTRAL') ?? 0;
  const negative = map.get('NEGATIVE') ?? 0;
  const total = positive + neutral + negative || 1;

  return (
    <div className="space-y-3 mt-4">
      <ToneRow label={tr('긍정')} count={positive} total={total} color="bg-green-600" />
      <ToneRow label={tr('중립')} count={neutral} total={total} color="bg-slate-400" />
      <ToneRow label={tr('부정')} count={negative} total={total} color="bg-red-600" />
    </div>
  );
}

function ToneRow({ label, count, total, color }: { label: string; count: number; total: number; color: string }) {
  const pct = (count / total) * 100;
  return (
    <div className="flex items-center gap-3 text-sm">
      <div className="w-12 text-gray-500">{label}</div>
      <div className="flex-1 h-5 bg-gray-100 rounded overflow-hidden">
        <div className={`h-full rounded ${color}`} style={{ width: `${pct}%` }} />
      </div>
      <div className="w-10 text-right font-semibold">{count}</div>
    </div>
  );
}

function SectionSkeleton({ h }: { h: string }) {
  return <div className={`mb-4 animate-pulse rounded-2xl border border-spark-border bg-spark-subtle/60 ${h}`} aria-busy="true" />;
}

// 투자·펀드 분석 패널 — 집계 실패해도 대시보드는 살린다(빈 상태로 보인다).
type DrillProps = { t: any; dd: DealFilter | null; ddHref: (f: DealFilter | null) => string };
async function FundSection({ t, dd, ddHref }: DrillProps) {
  const stats = await getFundStats(90).catch(e => { console.error('[dashboard] 펀드 분석 실패', e); return { days: 90, total: 0 } as any; });
  return <FundAnalysis stats={stats} t={t} dd={dd} ddHref={ddHref} />;
}
async function DealSection({ t, dd, ddHref }: DrillProps) {
  const stats = await getDealStats(90).catch(e => { console.error('[dashboard] 투자 유치 분석 실패', e); return { days: 90, total: 0 } as any; });
  return <DealAnalysis stats={stats} t={t} dd={dd} ddHref={ddHref} />;
}
// 맨 위 3줄 요약 — 크론이 만든 AI 요약을 읽기만. 없으면 집계 숫자로 기본 요약(출처 표시를 다르게).
async function InsightSection({ t, userEmail }: { t: any; userEmail: string | null }) {
  const [data, f, m, feedback, pastFunds] = await Promise.all([
    getDealInsight().catch(() => null),
    getFundStats(90).catch(() => null),
    getMatchStats({ days: 90 }).catch(() => null),
    getFundFeedback(userEmail),
    getInvestingExternalFunds().catch(() => null),
  ]);
  // 펀드마다 분야가 맞는 우리 포폴(이름·수) — AI 분석 전에도 카드에 보인다.
  const fits: Record<string, FundFit> = {};
  for (const r of f?.rows ?? []) {
    const buckets = [...new Set(r.sectors.map(s => sectorOf(s)).filter(b => b !== '기타' && b !== '미상'))];
    const names = (m?.companies ?? []).filter(c => buckets.includes(c.bucket)).map(c => c.name);
    fits[r.name] = { count: names.length, names, bucket: buckets[0] ?? null };
  }
  let fallback: string[] = [];
  if (!data) {
    const d = await getDealStats(90).catch(() => null);
    const topSec = d?.matrix.find(x => x.sector !== '미상');
    if (d && d.total) fallback.push(t('최근 90일 국내 딜 {n}건 — 가장 많은 분야는 {s}({c}건).', { n: d.total, s: t(topSec?.sector ?? '—'), c: topSec?.total ?? 0 }));
    if (d?.investors[0]) fallback.push(t('가장 활발한 하우스는 {h}({n}건 참여).', { h: d.investors[0].name, n: d.investors[0].deals }));
    if (f && f.total) fallback.push(t('펀드 소식 {n}개 — 결성 완료 {c}, GP 선정 {g}, 출자 공고 {a}.', { n: f.total, c: f.byStage.CLOSED, g: f.byStage.GP_SELECTED, a: f.byStage.ANNOUNCED }));
    if (!fallback.length && !(f?.rows.length) && !(pastFunds?.rows.length)) return null;
  }
  return <DealInsightPanel data={data} fallback={fallback} t={t} funds={f?.rows ?? []} fits={fits} feedback={feedback} pastFunds={pastFunds} />;
}
async function MatchSection({ t, sec, pc, hrefFor }: { t: any; sec?: string; pc?: string; hrefFor: (p: { sec?: string; pc?: string }) => string }) {
  const stats = await getMatchStats({ days: 90, bucket: sec, companyId: pc })
    .catch(e => { console.error('[dashboard] 포폴 매칭 실패', e); return { days: 90, buckets: [], companies: [], selected: null, houses: [], funds: [], newFunds: [], actions: {}, pipeline: [] }; });
  return <MatchAnalysis stats={stats} t={t} hrefFor={hrefFor} bucket={sec ?? null} />;
}
