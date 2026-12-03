import type { Metadata, Viewport } from 'next';
import { Inter, Zen_Kaku_Gothic_New } from 'next/font/google';

// お客様向けの在庫検索のページだけの見た目（2026-12-03〜）。/dispatch の「差配システム」の題名をお客様に見せないよう上書き
//   文字: 日本語は Zen Kaku Gothic New（すっきりした現代的なゴシック）、数字は Inter（値段・台数をきれいに揃える）
const jp = Zen_Kaku_Gothic_New({ weight: ['400', '500', '700', '900'], subsets: ['latin'], display: 'swap', preload: false, variable: '--font-jp' });
const num = Inter({ subsets: ['latin'], display: 'swap', variable: '--font-num' });

export const metadata: Metadata = {
  title: '在庫を探す｜松下モータース',
  description: '店内の在庫を車種で探して、展示場所を地図でご案内します。',
  robots: { index: false, follow: false }, // QR から開く店内向けのページ。検索エンジンには載せない
  appleWebApp: { capable: false },
};

export const viewport: Viewport = { themeColor: '#0a0b0f', width: 'device-width', initialScale: 1, viewportFit: 'cover' };

export default function StockLayout({ children }: { children: React.ReactNode }) {
  return <div className={`${jp.variable} ${num.variable}`}>{children}</div>;
}
