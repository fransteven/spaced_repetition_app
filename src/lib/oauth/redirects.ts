/**
 * Where an OAuth client may send the user back. Exact hosts and paths of the known MCP clients over
 * HTTPS, any loopback port over HTTP (Claude Code, Gemini CLI, MCP Inspector) and the app itself.
 * MCP_OAUTH_EXTRA_REDIRECT_HOSTS (comma separated) adds hosts without a deploy.
 */

const ALLOWED_HTTPS: { host: string; path?: string }[] = [
  { host: 'chatgpt.com', path: '/connector_platform_oauth_redirect' },
  { host: 'chat.openai.com' },
  { host: 'platform.openai.com' },
  { host: 'claude.ai', path: '/api/mcp/auth_callback' },
  { host: 'claude.com', path: '/api/mcp/auth_callback' },
  // Gemini (Enterprise / Agentspace) connectors.
  { host: 'oauth-redirect.googleusercontent.com' },
  { host: 'oauth-redirect-sandbox.googleusercontent.com' },
  { host: 'oauth-redirect-test.googleusercontent.com' },
  { host: 'vscode.dev' },
  { host: 'insiders.vscode.dev' },
];

const ALLOWED_HTTPS_SUFFIXES = ['.openai.com', '.anthropic.com'];
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

function extraHosts(): string[] {
  return (process.env.MCP_OAUTH_EXTRA_REDIRECT_HOSTS ?? '')
    .split(',')
    .map((host) => host.trim().toLowerCase())
    .filter(Boolean);
}

export function isAllowedRedirectUri(value: string, appOrigin: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.hash || value.includes('#') || url.username || url.password) return false;

  const host = url.hostname.toLowerCase();
  if (url.protocol === 'http:') return LOOPBACK.has(host);
  if (url.protocol !== 'https:') return false;

  if (url.origin === new URL(appOrigin).origin) return true;
  if (extraHosts().includes(host)) return true;
  if (ALLOWED_HTTPS.some((rule) => rule.host === host && (!rule.path || url.pathname === rule.path))) return true;
  return ALLOWED_HTTPS_SUFFIXES.some((suffix) => host.endsWith(suffix));
}
