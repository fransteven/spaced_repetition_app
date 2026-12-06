import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = { clients: [] as unknown[] };

function chain(rows: unknown[]): Record<string, unknown> {
  const proxy: Record<string, unknown> = new Proxy({}, {
    get(_, key) {
      if (key === 'then') return (resolve: (value: unknown) => void) => resolve(rows);
      return () => proxy;
    },
  });
  return proxy;
}

vi.mock('@/lib/db', () => ({ db: { select: () => chain(state.clients) } }));

const { parseScopes, validateAuthorizeRequest } = await import('./oauth-service');

const ORIGIN = 'https://neurocards.test';
const REDIRECT = 'https://claude.ai/api/mcp/auth_callback';
const CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
const CLIENT = { client_id: 'ncc_x', client_name: 'Claude', redirect_uris: [REDIRECT], scope: 'mcp:read mcp:write', disabled_at: null };

const valid = {
  client_id: 'ncc_x',
  redirect_uri: REDIRECT,
  response_type: 'code',
  code_challenge: CHALLENGE,
  code_challenge_method: 'S256',
  state: 'abc',
};

describe('validateAuthorizeRequest', () => {
  beforeEach(() => {
    state.clients = [CLIENT];
  });

  it('accepts a PKCE request and defaults to every scope', async () => {
    const result = await validateAuthorizeRequest({ ...valid, resource: `${ORIGIN}/api/mcp/` }, ORIGIN);
    expect(result).toMatchObject({ ok: true, request: { clientName: 'Claude', scopes: ['mcp:read', 'mcp:write'], resource: `${ORIGIN}/api/mcp` } });
  });

  it('never redirects for an unknown client or a foreign redirect URI', async () => {
    state.clients = [];
    expect(await validateAuthorizeRequest(valid, ORIGIN)).toMatchObject({ ok: false, redirectable: false });
    state.clients = [CLIENT];
    expect(await validateAuthorizeRequest({ ...valid, redirect_uri: 'https://evil.example/cb' }, ORIGIN)).toMatchObject({ ok: false, redirectable: false });
  });

  it('reports protocol errors to the registered redirect URI', async () => {
    expect(await validateAuthorizeRequest({ ...valid, code_challenge_method: 'plain' }, ORIGIN)).toMatchObject({
      ok: false, redirectable: true, error: 'invalid_request', redirectUri: REDIRECT, state: 'abc',
    });
    expect(await validateAuthorizeRequest({ ...valid, resource: 'https://other.example/api/mcp' }, ORIGIN)).toMatchObject({ error: 'invalid_target' });
    expect(await validateAuthorizeRequest({ ...valid, scope: 'admin' }, ORIGIN)).toMatchObject({ error: 'invalid_scope' });
  });

  it('keeps only known scopes', () => {
    expect(parseScopes('mcp:read openid')).toEqual(['mcp:read']);
    expect(parseScopes(undefined)).toEqual(['mcp:read', 'mcp:write']);
  });
});
