import { featureOff, hasFeature } from '@/lib/dispatch-features';
import { NextRequest, NextResponse } from 'next/server';
import QRCode from 'qrcode';
import { getRedis } from '@/lib/dispatch-redis';
import { isAdmin } from '@/lib/dispatch-admin';
import { isRegisteredDevice } from '@/lib/dispatch-photo';
import { issueStockToken } from '@/lib/dispatch-stock';

// お客様向け在庫検索の QR（2026-12-02〜）。営業のスマホ（X-Device-Token）か管理者（受付 iPad は入るときの暗証番号）だけ
//   3時間使えるリンクを作り、その QR の画像（data URL）と期限を返す
export async function GET(req: NextRequest) {
  const redis = getRedis();
  if (!(await hasFeature(redis, 'stockPage'))) return featureOff(); // この店舗では使わない機能（2026-12-29〜）
  if (!(await isAdmin(req)) && !(await isRegisteredDevice(redis, req.headers.get('x-device-token')))) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  const { url, exp } = await issueStockToken(redis);
  const qr = await QRCode.toDataURL(url, { margin: 1, width: 720, errorCorrectionLevel: 'M' });
  return NextResponse.json({ url, exp, qr }, { headers: { 'Cache-Control': 'no-store' } });
}
