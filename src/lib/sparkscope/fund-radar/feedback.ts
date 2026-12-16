// 펀드 레이더 O/X — 사람이 바로잡은 것을 저장하고 다음 조회부터 바로 반영한다.
// FundFeedback 표는 Fund 표에 있는 펀드만 가리킬 수 있어 공시에만 있는 조합에는 못 쓴다.
// 그래서 이미 있는 DashboardInsight(kind·key·JSON)에 담는다 — DB 구조를 바꾸지 않는다.
import { prisma } from '@/lib/prisma';
import { FEEDBACK_REASONS, HIDING_REASONS, type FeedbackReason, type RadarFeedback } from './types';

const KIND = 'fund_radar_feedback';
const keyOf = (fundId: string, email: string) => `${fundId}|${email}`;

/** 읽지 못하면 null — 화면은 O/X 버튼을 감추고 그 사실을 적는다. */
export async function readFeedback(): Promise<RadarFeedback[] | null> {
  try {
    const rows = await prisma.dashboardInsight.findMany({ where: { kind: KIND }, orderBy: { updatedAt: 'asc' } });
    const out: RadarFeedback[] = [];
    for (const r of rows) {
      try {
        const v = JSON.parse(r.value) as RadarFeedback;
        if (v.fundId && (v.verdict === 'O' || v.verdict === 'X')) out.push({ ...v, at: r.updatedAt.toISOString() });
      } catch { /* 깨진 줄은 건너뛴다 */ }
    }
    return out;
  } catch (e) {
    console.error('[fund-radar] 피드백 조회 실패', (e as Error).message);
    return null;
  }
}

export async function saveFeedback(f: { fundId: string; fundName: string; verdict: 'O' | 'X' | null; reason?: string | null; note?: string | null; email: string }): Promise<void> {
  const key = keyOf(f.fundId, f.email);
  if (!f.verdict) { await prisma.dashboardInsight.deleteMany({ where: { kind: KIND, key } }); return; }
  const reason = f.verdict === 'X' && FEEDBACK_REASONS.includes(f.reason as FeedbackReason) ? (f.reason as FeedbackReason) : null;
  const value = JSON.stringify({
    fundId: f.fundId, fundName: f.fundName, verdict: f.verdict, reason, note: f.note?.trim().slice(0, 500) || null, by: f.email,
  });
  await prisma.dashboardInsight.upsert({ where: { kind_key: { kind: KIND, key } }, create: { kind: KIND, key, value }, update: { value } });
}

export interface FeedbackEffect { hiddenBy: FeedbackReason | null; dropPurpose: boolean; o: number; x: number; notes: { reason: FeedbackReason | null; note: string | null }[] }
/** 의견이 갈리면 가장 나중에 누른 것을 따른다. rows는 오래된 순이어야 한다. */
export function effectOf(rows: RadarFeedback[]): FeedbackEffect {
  const last = rows[rows.length - 1];
  const x = rows.filter(r => r.verdict === 'X');
  return {
    hiddenBy: last?.verdict === 'X' && last.reason && HIDING_REASONS.includes(last.reason) ? last.reason : null,
    dropPurpose: last?.verdict === 'X' && last.reason === 'WRONG_PURPOSE',
    o: rows.length - x.length, x: x.length,
    notes: x.map(r => ({ reason: r.reason, note: r.note })),
  };
}
