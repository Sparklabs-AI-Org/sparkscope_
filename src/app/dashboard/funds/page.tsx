// 펀드 레이더 — 포트폴리오사 후속 투자를 연결할 수 있는 자펀드 찾기(벤처1본부·대표님용). 사내 전용.
// 자료를 어디서 모으는지는 lib/sparkscope/fund-radar/load.ts 참고.
import { redirect } from 'next/navigation';
import { getSessionUser } from '@/lib/authz';
import { isInternal } from '@/lib/roles';
import { getFundRadar, getRadarDeals } from '@/lib/sparkscope/fund-radar/load';
import { inScope, weekNews } from '@/lib/sparkscope/fund-radar/search';
import { FundRadar } from '@/components/FundRadar';

export const dynamic = 'force-dynamic';
export const preferredRegion = 'icn1';

export default async function FundsPage({ searchParams }: { searchParams: Record<string, string | undefined> }) {
  const viewer = await getSessionUser();
  if (!viewer || !isInternal(viewer.role)) redirect('/dashboard');
  const [radar, deals] = await Promise.all([getFundRadar(viewer.email), getRadarDeals()]);
  const rows = radar.rows.filter(r => r.stage === 'CLOSED' && inScope(r, 'all'));
  const news = weekNews(radar.rows, radar.today);
  return (
    <FundRadar rows={rows} deals={deals} meta={radar.meta} today={radar.today} mine={radar.mine} feedbackReady={radar.feedbackReady}
      news={{ newFunds: news.newFunds.map(r => r.id), enteredEnding: news.enteredEnding.map(r => r.id) }} initial={searchParams} />
  );
}
