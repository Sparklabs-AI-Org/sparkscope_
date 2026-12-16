// 펀드 레이더 O/X 저장. 사내 계정만. verdict를 비우면 내 기록을 지운다.
import { NextResponse } from 'next/server';
import { requireInternal } from '@/lib/authz';
import { saveFeedback } from '@/lib/sparkscope/fund-radar/feedback';

export const runtime = 'nodejs';

export async function POST(req: Request) {
  const auth = await requireInternal();
  if (!auth.ok) return auth.response;
  if (!auth.user.email) return NextResponse.json({ error: '계정 이메일을 확인할 수 없습니다.' }, { status: 400 });
  const b = await req.json().catch(() => null);
  const fundId = typeof b?.fundId === 'string' ? b.fundId.slice(0, 200) : '';
  const fundName = typeof b?.fundName === 'string' ? b.fundName.slice(0, 200) : '';
  const verdict = b?.verdict ?? null;
  if (!/^[a-z]_[0-9a-z가-힣]+$/.test(fundId)) return NextResponse.json({ error: 'fundId가 올바르지 않습니다.' }, { status: 400 });
  if (verdict !== null && verdict !== 'O' && verdict !== 'X') return NextResponse.json({ error: 'verdict 값이 올바르지 않습니다.' }, { status: 400 });
  try {
    await saveFeedback({ fundId, fundName, verdict, reason: typeof b.reason === 'string' ? b.reason : null, note: typeof b.note === 'string' ? b.note : null, email: auth.user.email });
    return NextResponse.json({ ok: true });
  } catch (e) {
    console.error('[fund-radar] 피드백 저장 실패', (e as Error).message);
    return NextResponse.json({ error: '저장하지 못했습니다.' }, { status: 500 });
  }
}
