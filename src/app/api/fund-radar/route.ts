// 펀드 레이더 JSON — 사내 로그인 계정용. 쓰는 법은 docs/fund-radar.md
import { NextResponse } from 'next/server';
import { requireInternal } from '@/lib/authz';
import { fundRadarResponse } from '@/lib/sparkscope/fund-radar/api';

export const runtime = 'nodejs';
export const preferredRegion = 'icn1';
export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const auth = await requireInternal();
  if (!auth.ok) return auth.response;
  try { return await fundRadarResponse(new URL(req.url)); } catch (e) {
    console.error('[api/fund-radar]', e);
    return NextResponse.json({ error: '조회하지 못했습니다.' }, { status: 500 });
  }
}
