// The Auth.js callbacks that carry the app's actual access-control decisions,
// extracted from auth.ts so they can be unit tested without importing the
// full NextAuth setup (adapter, provider, Neon pool). auth.ts wires these
// into its config unchanged — keep the logic here, not there.

import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

/**
 * Drives proxy.ts. A request with a verified session JWT is authorized. A
 * session-less request for exactly `/` is answered by the public demo
 * subtree: a rewrite to /demo/body (address bar unchanged), built from
 * request.nextUrl, never a literal host (AC-PD8, NFR-178). In production
 * next-auth has already swapped that origin for AUTH_URL's, so AUTH_URL must
 * name the origin serving the request, or the rewrite is proxied elsewhere.
 * Every other session-less request returns false, so Auth.js's default
 * redirect to pages.signIn with a callbackUrl still fires (AC-PD11). The
 * decision lives here, not in a proxy.ts wrapper, because the wrapper form
 * would replace that default redirect for every gated path.
 */
export function authorized({
  auth,
  request,
}: {
  auth: object | null;
  request?: NextRequest;
}): boolean | Response {
  if (auth) return true;
  if (request?.nextUrl.pathname === "/") {
    const url = request.nextUrl.clone();
    url.pathname = "/demo/body";
    return NextResponse.rewrite(url);
  }
  return false;
}

/**
 * Only addresses in ALLOWLISTED_EMAILS (comma-separated) may sign in
 * (case-insensitive, whitespace-trimmed, per entry). Runs when the magic
 * link is *requested*, so unlisted addresses are rejected before any email
 * is sent (and again on link verification). Fails closed: an unset, empty,
 * or malformed-to-zero-entries list denies every address.
 */
export function signIn({ user }: { user: { email?: string | null } }): boolean {
  const allowed = (process.env.ALLOWLISTED_EMAILS ?? "")
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry.length > 0);
  if (allowed.length === 0) {
    console.error("sign-in rejected: ALLOWLISTED_EMAILS has no usable entries");
    return false;
  }
  return allowed.includes(user.email?.trim().toLowerCase() ?? "");
}

type SessionUser = { name?: string | null; email?: string | null; image?: string | null };
type BareSession = { user: SessionUser; expires: string };

/**
 * Auth.js's default session assembly strips everything but name/email/image
 * from session.user. The JWT's sub claim already carries the adapter's real
 * users.id (set by @auth/core's default jwt callback for the email provider
 * this app uses, confirmed against node_modules/@auth/core/lib/actions/callback/index.js) —
 * this callback is the one place that restores it onto session.user.id.
 */
export function session({ session, token }: { session: BareSession; token: { sub?: string } }) {
  return {
    ...session,
    user: {
      ...session.user,
      id: token.sub ?? "",
    },
  };
}
