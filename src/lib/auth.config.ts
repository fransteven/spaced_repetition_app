import type { NextAuthConfig } from 'next-auth';
import { NextResponse } from 'next/server';

import { safeCallback } from '@/lib/oauth/safe-callback';

const AUTH_ROUTES = ['/login', '/register'];
const PROTECTED_ROUTE_PREFIXES = ['/', '/decks', '/study', '/reminders', '/mind-maps'];

function isProtectedRoute(pathname: string): boolean {
  return PROTECTED_ROUTE_PREFIXES.some((route) => {
    if (route === '/') {
      return pathname === '/';
    }

    return pathname === route || pathname.startsWith(`${route}/`);
  });
}

function isAuthRoute(pathname: string): boolean {
  return AUTH_ROUTES.some((route) => pathname === route || pathname.startsWith(`${route}/`));
}

export const authConfig: NextAuthConfig = {
  providers: [],
  pages: {
    signIn: '/login',
  },
  callbacks: {
    authorized({ auth, request: { nextUrl } }) {
      const isLoggedIn = !!auth?.user;

      if (isAuthRoute(nextUrl.pathname) && isLoggedIn) {
        // A signed-in user sent to /login by the OAuth consent page goes straight back to it.
        const callback = safeCallback(nextUrl.searchParams.get('callbackUrl'));
        return NextResponse.redirect(new URL(callback ?? '/', nextUrl));
      }

      if (isProtectedRoute(nextUrl.pathname)) {
        return isLoggedIn;
      }

      return true;
    },
    async jwt({ token, user }) {
      if (user) token.id = user.id;
      return token;
    },
    async session({ session, token }) {
      if (token.id) session.user.id = token.id as string;
      return session;
    },
  },
};
