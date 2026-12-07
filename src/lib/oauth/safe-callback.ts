/**
 * Where /login may send the user after signing in: only back to the OAuth consent page of this app.
 * Anything else (absolute URLs, protocol-relative "//", backslashes) is refused: no open redirect.
 */
const ALLOWED_PREFIX = '/oauth/authorize';

export function safeCallback(value: string | null | undefined): string | null {
  if (!value) return null;
  if (!value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return null;
  let url: URL;
  try {
    url = new URL(value, 'https://placeholder.invalid');
  } catch {
    return null;
  }
  if (url.origin !== 'https://placeholder.invalid') return null;
  if (url.pathname !== ALLOWED_PREFIX) return null;
  return `${url.pathname}${url.search}`;
}
