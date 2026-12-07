import { afterEach, describe, expect, it } from 'vitest';

import { authorizationServerMetadata, protectedResourceMetadata, wwwAuthenticate } from './metadata';
import { s256, verifyPkce } from './pkce';
import { isAllowedRedirectUri } from './redirects';
import { safeCallback } from './safe-callback';

const ORIGIN = 'https://neurocards.test';

describe('PKCE', () => {
  const verifier = 'a'.repeat(43) + '-._~';
  it('accepts the matching S256 verifier only', () => {
    expect(verifyPkce(verifier, s256(verifier))).toBe(true);
    expect(verifyPkce(`${verifier}x`, s256(verifier))).toBe(false);
    expect(verifyPkce('short', s256('short'))).toBe(false);
  });
});

describe('redirect allowlist', () => {
  afterEach(() => {
    delete process.env.MCP_OAUTH_EXTRA_REDIRECT_HOSTS;
  });

  it('accepts the known MCP clients and loopback', () => {
    for (const uri of [
      'https://chatgpt.com/connector_platform_oauth_redirect',
      'https://claude.ai/api/mcp/auth_callback',
      'https://oauth-redirect.googleusercontent.com/r/project',
      'http://localhost:7777/oauth/callback',
      'http://127.0.0.1:33418/callback',
      `${ORIGIN}/somewhere`,
    ]) {
      expect(isAllowedRedirectUri(uri, ORIGIN), uri).toBe(true);
    }
  });

  it('refuses other hosts, plain http, fragments and look-alikes', () => {
    for (const uri of [
      'https://evil.example/callback',
      'http://chatgpt.com/connector_platform_oauth_redirect',
      'https://claude.ai/other',
      'https://claude.ai.evil.example/api/mcp/auth_callback',
      'http://localhost.evil.example/cb',
      'https://claude.ai/api/mcp/auth_callback#frag',
      'javascript:alert(1)',
      'not a url',
    ]) {
      expect(isAllowedRedirectUri(uri, ORIGIN), uri).toBe(false);
    }
  });

  it('takes extra hosts from the environment', () => {
    process.env.MCP_OAUTH_EXTRA_REDIRECT_HOSTS = 'agents.example.com';
    expect(isAllowedRedirectUri('https://agents.example.com/cb', ORIGIN)).toBe(true);
  });
});

describe('safeCallback', () => {
  it('only lets the OAuth consent page through', () => {
    expect(safeCallback('/oauth/authorize?client_id=x&state=y')).toBe('/oauth/authorize?client_id=x&state=y');
    for (const value of ['https://evil.example/oauth/authorize', '//evil.example/oauth/authorize', '/\\evil.example', '/decks', null, '']) {
      expect(safeCallback(value), String(value)).toBeNull();
    }
  });
});

describe('metadata', () => {
  it('points the resource at the MCP endpoint and the issuer at the origin', () => {
    expect(protectedResourceMetadata(ORIGIN)).toMatchObject({
      resource: `${ORIGIN}/api/mcp`,
      authorization_servers: [ORIGIN],
      scopes_supported: ['mcp:read', 'mcp:write'],
    });
    expect(authorizationServerMetadata(ORIGIN)).toMatchObject({
      issuer: ORIGIN,
      authorization_endpoint: `${ORIGIN}/oauth/authorize`,
      token_endpoint: `${ORIGIN}/api/oauth/token`,
      registration_endpoint: `${ORIGIN}/api/oauth/register`,
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
    });
  });

  it('builds the exact 401 challenge', () => {
    expect(wwwAuthenticate(ORIGIN, 'Token "expired"')).toBe(
      `Bearer error="invalid_token", error_description="Token expired", scope="mcp:read mcp:write", resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/api/mcp"`,
    );
  });
});
