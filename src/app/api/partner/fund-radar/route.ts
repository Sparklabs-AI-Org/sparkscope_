// 펀드 레이더 JSON — 사내 다른 도구가 세션 없이 부른다. Authorization: Bearer <FUND_RADAR_API_KEY>
// 블루사이트용 PARTNER_API_KEY와 일부러 나눈다 — 외부 파트너 키로 사내 투자 자료가 열리면 안 된다.
// 키가 없으면 503으로 닫힌다. 사람 이름(O/X를 누가 눌렀는지)은 내보내지 않는다.
import { NextResponse } from 'next/server';
import { timingSafeEqual, createHash } from 'crypto';
import { fundRadarResponse } from '@/lib/sparkscope/fund-radar/api';

export const runtime = 'nodejs';
export const preferredRegion = 'icn1';
export const dynamic = 'force-dynamic';

const sha = (s: string) => createHash('sha256').update(s).digest();

export async function GET(req: Request) {
  const key = process.env.FUND_RADAR_API_KEY || '';
  if (key.length < 24) return NextResponse.json({ error: 'not configured' }, { status: 503 });
  const token = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ?? '';
  if (!timingSafeEqual(sha(token), sha(key))) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  try { return await fundRadarResponse(new URL(req.url)); } catch (e) {
    console.error('[api/partner/fund-radar]', e);
    return NextResponse.json({ error: 'failed' }, { status: 500 });
  }
}
