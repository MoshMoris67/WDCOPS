import { NextRequest, NextResponse } from 'next/server';
import { SESSION_COOKIE, verifySession } from '@/lib/auth';

const PUBLIC_PATHS = ['/sign-up-login-screen'];

// Optional pre-launch access gate. When ACCESS_GATE_KEY is set (runtime env var, e.g. on the
// Render demo), every page needs a cookie that proves the visitor opened the site once with
// ?key=<ACCESS_GATE_KEY>. Unset it to open the site to everyone. Not set on the office server.
const GATE_COOKIE = 'wd_gate';

async function gateToken(key: string): Promise<string> {
  const data = new TextEncoder().encode(`wdcops-gate:${key}`);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function gateBlockedResponse(): NextResponse {
  return new NextResponse(
    '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<title>Private</title><body style="font-family:system-ui;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0;background:#f8fafc;color:#334155">' +
      '<form method="get" style="text-align:center"><p>This site is not open yet.</p>' +
      '<input name="key" type="password" placeholder="Access key" autofocus style="padding:8px;border:1px solid #cbd5e1;border-radius:6px"> ' +
      '<button style="padding:8px 14px;border:0;border-radius:6px;background:#1d4ed8;color:#fff">Enter</button></form></body>',
    { status: 401, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex' } },
  );
}

export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;

  const gateKey = process.env.ACCESS_GATE_KEY;
  if (gateKey) {
    const expected = await gateToken(gateKey);
    if (req.cookies.get(GATE_COOKIE)?.value !== expected) {
      if (req.nextUrl.searchParams.get('key') === gateKey) {
        const clean = req.nextUrl.clone();
        clean.searchParams.delete('key');
        const res = NextResponse.redirect(clean);
        res.cookies.set(GATE_COOKIE, expected, {
          httpOnly: true,
          secure: req.nextUrl.protocol === 'https:',
          sameSite: 'lax',
          path: '/',
          maxAge: 60 * 60 * 24 * 30,
        });
        return res;
      }
      return gateBlockedResponse();
    }
  }

  if (PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`))) {
    return NextResponse.next();
  }

  const token = req.cookies.get(SESSION_COOKIE)?.value;
  const session = token ? await verifySession(token) : null;

  if (!session) {
    const loginUrl = new URL('/sign-up-login-screen', req.url);
    loginUrl.searchParams.set('next', pathname);
    return NextResponse.redirect(loginUrl);
  }

  return NextResponse.next();
}

export const config = {
  matcher: ['/((?!api|_next/static|_next/image|favicon.ico|assets|manifest.json|sw.js|offline.html|icon-192.png|icon-512.png|icon-maskable-512.png).*)'],
};
