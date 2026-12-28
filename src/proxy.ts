import { NextRequest, NextResponse } from 'next/server';

const AUTH_COOKIE = 'matsushita_auth';

export function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl;

  if (
    pathname === '/login' ||
    pathname.startsWith('/api/auth') ||
    pathname.startsWith('/dispatch') ||
    pathname.startsWith('/api/dispatch') ||
    pathname.startsWith('/api/platform') || // 本部の API（X-Platform-Key で守る。2026-12-29〜）
    // 性格診断は X で公開する（2026-12-10 ユーザー指定）。キャラクターの絵も
    pathname.startsWith('/personality') ||
    pathname.startsWith('/characters/')
  ) {
    return NextResponse.next();
  }

  const cookie = req.cookies.get(AUTH_COOKIE);
  if (cookie?.value === process.env.BASIC_AUTH_PASSWORD) {
    return NextResponse.next();
  }

  return NextResponse.redirect(new URL('/login', req.url));
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
