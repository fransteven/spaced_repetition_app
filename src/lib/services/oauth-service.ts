import { createHash, randomBytes } from 'node:crypto';
import { and, count, desc, eq, gt, isNull, lt, or } from 'drizzle-orm';

import { db } from '@/lib/db';
import { oauthClients, oauthCodes, oauthGrants, oauthTokens } from '@/lib/db/schema';
import { MCP_SCOPES, isMcpScope, type McpScope } from '@/lib/mcp/actor';
import { mcpResource } from '@/lib/oauth/metadata';
import { isCodeChallenge, verifyPkce } from '@/lib/oauth/pkce';
import { isAllowedRedirectUri } from '@/lib/oauth/redirects';
import { ServiceError } from '@/lib/services/service-error';

/**
 * OAuth 2.1 authorization server for the MCP endpoint, written on top of NextAuth sessions.
 * Public clients with PKCE S256 only; dynamic client registration (RFC 7591); refresh tokens rotate
 * on every use and reusing a rotated one revokes the whole grant.
 */

export const ACCESS_TOKEN_TTL_S = 60 * 60;
const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const CODE_TTL_MS = 10 * 60 * 1000;
const REGISTRATIONS_PER_HOUR_PER_IP = 20;
const LAST_USED_RESOLUTION_MS = 5 * 60 * 1000;
const MAX_REDIRECT_URIS = 10;

const ACCESS_PREFIX = 'nco_';
const REFRESH_PREFIX = 'ncr_';
const CLIENT_PREFIX = 'ncc_';
const OPAQUE_SHAPE = /^[A-Za-z0-9_-]{43}$/;

/** RFC 6749 §5.2 error, mapped to an HTTP response by the routes. */
export class OAuthError extends Error {
  public constructor(
    public readonly error: string,
    public readonly description: string,
    public readonly status = 400,
  ) {
    super(description);
  }
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function opaque(prefix: string): string {
  return `${prefix}${randomBytes(32).toString('base64url')}`;
}

function hasShape(token: string, prefix: string): boolean {
  return token.startsWith(prefix) && OPAQUE_SHAPE.test(token.slice(prefix.length));
}

export function parseScopes(scope: string | null | undefined): McpScope[] {
  if (!scope?.trim()) return [...MCP_SCOPES];
  return [...new Set(scope.trim().split(/\s+/).filter(isMcpScope))];
}

/** Normalizes trailing slashes so "…/api/mcp/" and "…/api/mcp" are the same resource. */
function sameResource(value: string, origin: string): boolean {
  return value.replace(/\/+$/, '') === mcpResource(origin);
}

// ── Registration (RFC 7591) ────────────────────────────────────────────────────────────────────

export interface RegistrationInput {
  redirect_uris?: unknown;
  client_name?: unknown;
  grant_types?: unknown;
  response_types?: unknown;
  scope?: unknown;
}

export interface RegisteredClient {
  client_id: string;
  client_id_issued_at: number;
  client_name: string;
  redirect_uris: string[];
  grant_types: string[];
  response_types: string[];
  token_endpoint_auth_method: 'none';
  scope: string;
}

function stringList(value: unknown): string[] | null {
  return Array.isArray(value) && value.every((item) => typeof item === 'string') ? value : null;
}

export async function registerClient(input: RegistrationInput, origin: string, ip: string | null): Promise<RegisteredClient> {
  const redirectUris = stringList(input.redirect_uris);
  if (!redirectUris || redirectUris.length === 0 || redirectUris.length > MAX_REDIRECT_URIS) {
    throw new OAuthError('invalid_redirect_uri', 'redirect_uris must list 1 to 10 URIs');
  }
  const refused = redirectUris.find((uri) => !isAllowedRedirectUri(uri, origin));
  if (refused) throw new OAuthError('invalid_redirect_uri', `Redirect URI not allowed: ${refused}`);

  const grantTypes = stringList(input.grant_types) ?? ['authorization_code', 'refresh_token'];
  if (grantTypes.some((type) => type !== 'authorization_code' && type !== 'refresh_token')) {
    throw new OAuthError('invalid_client_metadata', 'Only authorization_code and refresh_token are supported');
  }
  const responseTypes = stringList(input.response_types) ?? ['code'];
  if (responseTypes.some((type) => type !== 'code')) {
    throw new OAuthError('invalid_client_metadata', 'Only the "code" response type is supported');
  }

  const ipHash = ip ? sha256(ip) : null;
  if (ipHash) {
    const [recent] = await db
      .select({ total: count() })
      .from(oauthClients)
      .where(and(eq(oauthClients.registered_ip, ipHash), gt(oauthClients.created_at, new Date(Date.now() - 60 * 60 * 1000))));
    if ((recent?.total ?? 0) >= REGISTRATIONS_PER_HOUR_PER_IP) {
      throw new OAuthError('too_many_requests', 'Too many client registrations. Try again later.', 429);
    }
  }

  const name = typeof input.client_name === 'string' && input.client_name.trim() ? input.client_name.trim().slice(0, 100) : 'AI assistant';
  const scope = parseScopes(typeof input.scope === 'string' ? input.scope : null).join(' ') || MCP_SCOPES.join(' ');
  const clientId = opaque(CLIENT_PREFIX);
  const [client] = await db
    .insert(oauthClients)
    .values({ client_id: clientId, client_name: name, redirect_uris: redirectUris, scope, registered_ip: ipHash })
    .returning({ created_at: oauthClients.created_at });

  return {
    client_id: clientId,
    client_id_issued_at: Math.floor(client.created_at.getTime() / 1000),
    client_name: name,
    redirect_uris: redirectUris,
    grant_types: grantTypes,
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
    scope,
  };
}

// ── Authorization request ──────────────────────────────────────────────────────────────────────

export interface AuthorizeParams {
  client_id?: string;
  redirect_uri?: string;
  response_type?: string;
  code_challenge?: string;
  code_challenge_method?: string;
  scope?: string;
  state?: string;
  resource?: string;
}

export interface ValidAuthorizeRequest {
  clientId: string;
  clientName: string;
  redirectUri: string;
  codeChallenge: string;
  scopes: McpScope[];
  state: string | null;
  resource: string | null;
}

export type AuthorizeValidation =
  | { ok: true; request: ValidAuthorizeRequest }
  /** Client or redirect URI cannot be trusted: show an error page, never redirect. */
  | { ok: false; redirectable: false; error: string }
  /** The client is known: report the error to its redirect URI. */
  | { ok: false; redirectable: true; redirectUri: string; error: string; description: string; state: string | null };

export async function validateAuthorizeRequest(params: AuthorizeParams, origin: string): Promise<AuthorizeValidation> {
  if (!params.client_id) return { ok: false, redirectable: false, error: 'Missing client_id.' };
  const [client] = await db
    .select()
    .from(oauthClients)
    .where(and(eq(oauthClients.client_id, params.client_id), isNull(oauthClients.disabled_at)));
  if (!client) return { ok: false, redirectable: false, error: 'This app is not registered with NeuroCards. Reconnect it from the app.' };

  // With a single registered URI the parameter may be omitted (RFC 6749 §3.1.2.3).
  const redirectUri = params.redirect_uri ?? (client.redirect_uris.length === 1 ? client.redirect_uris[0] : undefined);
  if (!redirectUri || !client.redirect_uris.includes(redirectUri) || !isAllowedRedirectUri(redirectUri, origin)) {
    return { ok: false, redirectable: false, error: 'The redirect address does not match this app’s registration.' };
  }

  const state = params.state ?? null;
  const fail = (error: string, description: string): AuthorizeValidation => ({ ok: false, redirectable: true, redirectUri, error, description, state });

  if (params.response_type !== 'code') return fail('unsupported_response_type', 'Only response_type=code is supported');
  if (params.code_challenge_method !== 'S256' || !params.code_challenge || !isCodeChallenge(params.code_challenge)) {
    return fail('invalid_request', 'PKCE with code_challenge_method=S256 is required');
  }
  if (params.resource && !sameResource(params.resource, origin)) {
    return fail('invalid_target', `resource must be ${mcpResource(origin)}`);
  }
  const requested = parseScopes(params.scope);
  const allowedByClient = parseScopes(client.scope);
  const scopes = requested.filter((scope) => allowedByClient.includes(scope));
  if (scopes.length === 0) return fail('invalid_scope', `Supported scopes: ${MCP_SCOPES.join(' ')}`);

  return {
    ok: true,
    request: {
      clientId: client.client_id,
      clientName: client.client_name,
      redirectUri,
      codeChallenge: params.code_challenge,
      scopes,
      state,
      resource: params.resource ? mcpResource(origin) : null,
    },
  };
}

export function redirectWith(redirectUri: string, values: Record<string, string | null>): string {
  const url = new URL(redirectUri);
  for (const [key, value] of Object.entries(values)) if (value !== null) url.searchParams.set(key, value);
  return url.toString();
}

/** The user approved: record the grant (subset of the requested scopes) and issue a one-time code. */
export async function approveAuthorization(userId: string, request: ValidAuthorizeRequest, granted: readonly McpScope[], origin: string): Promise<string> {
  const scopes = granted.filter((scope) => request.scopes.includes(scope));
  if (scopes.length === 0) throw new ServiceError('VALIDATION_ERROR', 'Choose what the app may do');

  const code = randomBytes(32).toString('base64url');
  await db.transaction(async (tx) => {
    const now = new Date();
    const [existing] = await tx
      .select({ id: oauthGrants.id })
      .from(oauthGrants)
      .where(and(eq(oauthGrants.user_id, userId), eq(oauthGrants.client_id, request.clientId), isNull(oauthGrants.revoked_at)));
    let grantId = existing?.id;
    if (grantId) {
      await tx.update(oauthGrants).set({ scopes, updated_at: now }).where(eq(oauthGrants.id, grantId));
    } else {
      const [grant] = await tx.insert(oauthGrants).values({ user_id: userId, client_id: request.clientId, scopes }).returning({ id: oauthGrants.id });
      grantId = grant.id;
    }
    await tx.insert(oauthCodes).values({
      code_hash: sha256(code),
      grant_id: grantId,
      client_id: request.clientId,
      redirect_uri: request.redirectUri,
      code_challenge: request.codeChallenge,
      scopes,
      resource: request.resource,
      expires_at: new Date(now.getTime() + CODE_TTL_MS),
    });
  });
  return redirectWith(request.redirectUri, { code, state: request.state, iss: origin });
}

// ── Token endpoint ─────────────────────────────────────────────────────────────────────────────

export interface TokenResponse {
  access_token: string;
  token_type: 'Bearer';
  expires_in: number;
  refresh_token: string;
  scope: string;
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function issueTokens(tx: Tx, grantId: string, scopes: McpScope[]): Promise<{ response: TokenResponse; refreshId: string }> {
  const now = Date.now();
  const access = opaque(ACCESS_PREFIX);
  const refresh = opaque(REFRESH_PREFIX);
  await tx.insert(oauthTokens).values({
    grant_id: grantId,
    kind: 'access',
    token_hash: sha256(access),
    scopes,
    expires_at: new Date(now + ACCESS_TOKEN_TTL_S * 1000),
  });
  const [refreshRow] = await tx
    .insert(oauthTokens)
    .values({ grant_id: grantId, kind: 'refresh', token_hash: sha256(refresh), scopes, expires_at: new Date(now + REFRESH_TOKEN_TTL_MS) })
    .returning({ id: oauthTokens.id });
  return {
    response: { access_token: access, token_type: 'Bearer', expires_in: ACCESS_TOKEN_TTL_S, refresh_token: refresh, scope: scopes.join(' ') },
    refreshId: refreshRow.id,
  };
}

export interface CodeExchange {
  code?: string;
  code_verifier?: string;
  client_id?: string;
  redirect_uri?: string;
  resource?: string;
}

export async function exchangeCode(input: CodeExchange, origin: string): Promise<TokenResponse> {
  if (!input.code || !input.code_verifier || !input.client_id) {
    throw new OAuthError('invalid_request', 'code, code_verifier and client_id are required');
  }
  const invalid = new OAuthError('invalid_grant', 'The authorization code is invalid, expired or already used');

  // Atomic, single use, committed on its own: a failed check below still burns the code.
  const now = new Date();
  const [code] = await db
    .update(oauthCodes)
    .set({ consumed_at: now })
    .where(and(eq(oauthCodes.code_hash, sha256(input.code)), isNull(oauthCodes.consumed_at), gt(oauthCodes.expires_at, now)))
    .returning();
  if (!code) throw invalid;
  if (code.client_id !== input.client_id) throw invalid;
  if (input.redirect_uri && input.redirect_uri !== code.redirect_uri) throw invalid;
  if (!verifyPkce(input.code_verifier, code.code_challenge)) throw new OAuthError('invalid_grant', 'PKCE verification failed');
  if (input.resource && !sameResource(input.resource, origin)) throw new OAuthError('invalid_target', `resource must be ${mcpResource(origin)}`);

  const [grant] = await db
    .select({ id: oauthGrants.id })
    .from(oauthGrants)
    .where(and(eq(oauthGrants.id, code.grant_id), isNull(oauthGrants.revoked_at)));
  if (!grant) throw invalid;
  return db.transaction(async (tx) => (await issueTokens(tx, grant.id, code.scopes.filter(isMcpScope))).response);
}

export interface RefreshInput {
  refresh_token?: string;
  client_id?: string;
  scope?: string;
}

async function revokeGrantById(grantId: string): Promise<void> {
  const now = new Date();
  await db.transaction(async (tx) => {
    await tx.update(oauthGrants).set({ revoked_at: now, updated_at: now }).where(and(eq(oauthGrants.id, grantId), isNull(oauthGrants.revoked_at)));
    await tx.update(oauthTokens).set({ revoked_at: now }).where(and(eq(oauthTokens.grant_id, grantId), isNull(oauthTokens.revoked_at)));
  });
}

export async function refreshTokens(input: RefreshInput): Promise<TokenResponse> {
  if (!input.refresh_token || !input.client_id) throw new OAuthError('invalid_request', 'refresh_token and client_id are required');
  const invalid = new OAuthError('invalid_grant', 'The refresh token is invalid or expired');
  if (!hasShape(input.refresh_token, REFRESH_PREFIX)) throw invalid;

  const [row] = await db
    .select({ token: oauthTokens, grant: oauthGrants })
    .from(oauthTokens)
    .innerJoin(oauthGrants, eq(oauthGrants.id, oauthTokens.grant_id))
    .where(and(eq(oauthTokens.token_hash, sha256(input.refresh_token)), eq(oauthTokens.kind, 'refresh')));
  if (!row || row.grant.client_id !== input.client_id || row.grant.revoked_at) throw invalid;

  // Reuse of a rotated refresh token means it leaked: revoke everything issued under this grant.
  if (row.token.replaced_by || row.token.revoked_at) {
    await revokeGrantById(row.grant.id);
    throw invalid;
  }
  if (row.token.expires_at.getTime() <= Date.now()) throw invalid;

  const current = row.token.scopes.filter(isMcpScope);
  const requested = input.scope ? parseScopes(input.scope) : current;
  if (requested.some((scope) => !current.includes(scope)) || requested.length === 0) {
    throw new OAuthError('invalid_scope', 'A refresh cannot add scopes');
  }

  try {
    return await db.transaction(async (tx) => {
      const now = new Date();
      const { response, refreshId } = await issueTokens(tx, row.grant.id, requested);
      const [claimed] = await tx
        .update(oauthTokens)
        .set({ replaced_by: refreshId, revoked_at: now })
        .where(and(eq(oauthTokens.id, row.token.id), isNull(oauthTokens.replaced_by), isNull(oauthTokens.revoked_at)))
        .returning({ id: oauthTokens.id });
      // Someone else rotated it first: roll back the new tokens and treat it as reuse.
      if (!claimed) throw invalid;
      return response;
    });
  } catch (error) {
    if (error === invalid) await revokeGrantById(row.grant.id);
    throw error;
  }
}

/** RFC 7009: always succeeds from the client's point of view. A refresh token revokes its grant. */
export async function revokeToken(token: string | undefined, clientId: string | undefined): Promise<void> {
  if (!token) return;
  const [row] = await db
    .select({ id: oauthTokens.id, kind: oauthTokens.kind, grant_id: oauthTokens.grant_id, client_id: oauthGrants.client_id })
    .from(oauthTokens)
    .innerJoin(oauthGrants, eq(oauthGrants.id, oauthTokens.grant_id))
    .where(eq(oauthTokens.token_hash, sha256(token)));
  if (!row || (clientId && row.client_id !== clientId)) return;
  if (row.kind === 'refresh') {
    await revokeGrantById(row.grant_id);
  } else {
    await db.update(oauthTokens).set({ revoked_at: new Date() }).where(eq(oauthTokens.id, row.id));
  }
}

// ── Resource server side ───────────────────────────────────────────────────────────────────────

export interface OAuthCaller {
  userId: string;
  grantId: string;
  clientName: string;
  scopes: McpScope[];
}

export function isOAuthAccessToken(token: string): boolean {
  return hasShape(token, ACCESS_PREFIX);
}

export async function resolveAccessToken(token: string): Promise<OAuthCaller | null> {
  if (!isOAuthAccessToken(token)) return null;
  const now = new Date();
  const [row] = await db
    .select({
      scopes: oauthTokens.scopes,
      grant_id: oauthGrants.id,
      user_id: oauthGrants.user_id,
      last_used_at: oauthGrants.last_used_at,
      client_name: oauthClients.client_name,
    })
    .from(oauthTokens)
    .innerJoin(oauthGrants, eq(oauthGrants.id, oauthTokens.grant_id))
    .innerJoin(oauthClients, eq(oauthClients.client_id, oauthGrants.client_id))
    .where(and(
      eq(oauthTokens.token_hash, sha256(token)),
      eq(oauthTokens.kind, 'access'),
      isNull(oauthTokens.revoked_at),
      gt(oauthTokens.expires_at, now),
      isNull(oauthGrants.revoked_at),
      isNull(oauthClients.disabled_at),
    ));
  if (!row) return null;
  if (!row.last_used_at || now.getTime() - row.last_used_at.getTime() > LAST_USED_RESOLUTION_MS) {
    await db.update(oauthGrants).set({ last_used_at: now }).where(eq(oauthGrants.id, row.grant_id));
  }
  return { userId: row.user_id, grantId: row.grant_id, clientName: row.client_name, scopes: row.scopes.filter(isMcpScope) };
}

// ── Settings: connected apps ───────────────────────────────────────────────────────────────────

export interface ConnectedApp {
  id: string;
  client_name: string;
  scopes: string[];
  created_at: Date;
  last_used_at: Date | null;
}

export async function listConnectedApps(userId: string): Promise<ConnectedApp[]> {
  return db
    .select({
      id: oauthGrants.id,
      client_name: oauthClients.client_name,
      scopes: oauthGrants.scopes,
      created_at: oauthGrants.created_at,
      last_used_at: oauthGrants.last_used_at,
    })
    .from(oauthGrants)
    .innerJoin(oauthClients, eq(oauthClients.client_id, oauthGrants.client_id))
    .where(and(eq(oauthGrants.user_id, userId), isNull(oauthGrants.revoked_at)))
    .orderBy(desc(oauthGrants.created_at));
}

export async function revokeConnectedApp(userId: string, grantId: string): Promise<void> {
  const [grant] = await db.select({ user_id: oauthGrants.user_id }).from(oauthGrants).where(eq(oauthGrants.id, grantId));
  if (!grant) throw new ServiceError('NOT_FOUND', 'Connected app not found');
  if (grant.user_id !== userId) throw new ServiceError('FORBIDDEN', 'Access denied');
  await revokeGrantById(grantId);
}

/** Daily cleanup: drop expired codes and tokens that can no longer be used. */
export async function purgeExpiredOAuthRows(now = new Date()): Promise<{ codes: number; tokens: number }> {
  const codes = await db
    .delete(oauthCodes)
    .where(or(lt(oauthCodes.expires_at, now), lt(oauthCodes.consumed_at, new Date(now.getTime() - CODE_TTL_MS))))
    .returning({ hash: oauthCodes.code_hash });
  const tokens = await db
    .delete(oauthTokens)
    .where(lt(oauthTokens.expires_at, new Date(now.getTime() - 24 * 60 * 60 * 1000)))
    .returning({ id: oauthTokens.id });
  return { codes: codes.length, tokens: tokens.length };
}
