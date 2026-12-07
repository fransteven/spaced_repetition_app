import { PUBLIC_CORS } from '@/lib/oauth/metadata';
import { OAuthError } from '@/lib/services/oauth-service';

/** JSON for OAuth endpoints: CORS for browser-based clients, never cached (RFC 6749 §5.1). */
export function oauthJson(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return Response.json(body, {
    status,
    headers: { ...PUBLIC_CORS, 'Cache-Control': 'no-store', Pragma: 'no-cache', ...extra },
  });
}

export function publicJson(body: unknown): Response {
  return Response.json(body, { headers: { ...PUBLIC_CORS, 'Cache-Control': 'public, max-age=300' } });
}

export function oauthPreflight(): Response {
  return new Response(null, { status: 204, headers: PUBLIC_CORS });
}

export function oauthFailure(error: unknown, context: string): Response {
  if (error instanceof OAuthError) {
    return oauthJson({ error: error.error, error_description: error.description }, error.status);
  }
  console.error(context, error);
  return oauthJson({ error: 'server_error', error_description: 'Something went wrong. Try again.' }, 500);
}

/** Token and revoke requests come as form data (RFC 6749) but some clients send JSON. */
export async function readParams(request: Request): Promise<Record<string, string>> {
  const type = request.headers.get('content-type') ?? '';
  const entries: Record<string, string> = {};
  if (type.includes('application/json')) {
    const body: unknown = await request.json().catch(() => null);
    if (body && typeof body === 'object' && !Array.isArray(body)) {
      for (const [key, value] of Object.entries(body)) if (typeof value === 'string') entries[key] = value;
    }
    return entries;
  }
  const form = new URLSearchParams(await request.text());
  for (const [key, value] of form) entries[key] = value;
  return entries;
}

export function clientIp(request: Request): string | null {
  return request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || request.headers.get('x-real-ip') || null;
}
