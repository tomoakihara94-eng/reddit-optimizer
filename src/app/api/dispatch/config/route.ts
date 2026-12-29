import { NextResponse } from 'next/server';
import { getBaseRedis, getRedis, getStaff } from '@/lib/dispatch-redis';
import { getFeatures } from '@/lib/dispatch-features';
import { tenantName } from '@/lib/dispatch-platform';
import { getLabels } from '@/lib/dispatch-labels';
import { isLegacyTenant, tenantOf } from '@/lib/dispatch-tenant';
import {
  RESPONSES, RESPONSE_LABELS, type Response, MUTE_CUSTOM_MAX_MIN, STAFF_CONDITIONS, CUSTOMER_TYPES, MUTE_OPTIONS_MIN, QUIET_START, QUIET_END, WINDOW_MS, KIOSK_NAMES,
} from '@/lib/dispatch-config';

// アプリが起動時に読む共通の設定。スタッフ一覧などをサーバーだけで管理するため（アプリ側は予備の初期値のみ）
// マニュアルで公開している情報だけを返す（暗証番号は不要）
export async function GET() {
  const redis = getRedis();
  const staff = await getStaff(redis);
  const legacy = isLegacyTenant(await tenantOf(redis)); // 受付用の名前（馬塚 基成 など）は松下だけ
  const labels = await getLabels(redis);
  const label = (r: string) => RESPONSE_LABELS[r as Response] ?? r;
  const body = {
    version: 1,
    staff: staff.map(({ id, name }) => ({ id, name, ...(legacy && KIOSK_NAMES[id] ? { kioskName: KIOSK_NAMES[id] } : {}) })),
    responses: Object.entries(RESPONSES).map(([value, points]) => ({ value, label: label(value), points })),
    staffConditions: Object.entries(STAFF_CONDITIONS).map(([value, points]) => ({ value, points })),
    customerTypes: [...CUSTOMER_TYPES],
    inquirySources: labels.inquirySources,
    inquiryLines: labels.inquiryLines,
    visitDispatchers: labels.visitDispatchers,
    phoneReceivers: labels.phoneReceivers,
    muteOptionsMin: MUTE_OPTIONS_MIN,
    muteCustomMaxMin: MUTE_CUSTOM_MAX_MIN,
    quiet: { start: QUIET_START, end: QUIET_END },
    windowSec: WINDOW_MS / 1000,
    // 店舗ごとの機能の ON/OFF と店舗名（2026-12-29〜。アプリは OFF の機能を出さない。古いアプリは読まない＝松下は全部 ON）
    features: await getFeatures(redis),
    ...(legacy ? {} : { tenantName: await tenantName(getBaseRedis(), await tenantOf(redis)) }),
  };
  return NextResponse.json(body, { headers: { 'Cache-Control': 'no-store' } });
}
