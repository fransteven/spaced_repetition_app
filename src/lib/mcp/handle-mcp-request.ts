import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';

import type { McpActor } from '@/lib/mcp/actor';
import { activityHooks } from '@/lib/mcp/activity-hooks';
import { publicOrigin } from '@/lib/mcp/links';
import { buildNeuroCardsMcpServer } from '@/lib/mcp/neurocards-mcp-server';
import { wwwAuthenticate } from '@/lib/oauth/metadata';
import { resolveApiTokenRecord } from '@/lib/services/api-token-service';
import { isOAuthAccessToken, resolveAccessToken } from '@/lib/services/oauth-service';

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, Mcp-Session-Id, Mcp-Protocol-Version, Last-Event-ID',
  'Access-Control-Expose-Headers': 'Mcp-Session-Id, WWW-Authenticate',
};

function withCors(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(CORS_HEADERS)) headers.set(key, value);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function jsonRpcError(status: number, message: string, extraHeaders: Record<string, string> = {}): Response {
  return withCors(
    Response.json({ jsonrpc: '2.0', error: { code: -32001, message }, id: null }, { status, headers: extraHeaders }),
  );
}

export function mcpPreflight(): Response {
  return new Response(null, { status: 204, headers: { ...CORS_HEADERS, 'Access-Control-Max-Age': '86400' } });
}

/** Resolves the bearer credential (OAuth access token or personal nck_ token) to the caller. */
export async function resolveMcpActor(token: string): Promise<McpActor | null> {
  if (isOAuthAccessToken(token)) {
    const caller = await resolveAccessToken(token);
    if (!caller) return null;
    return {
      userId: caller.userId,
      credentialId: `oauth:${caller.grantId}`,
      clientName: caller.clientName,
      scopes: caller.scopes,
      authMethod: 'oauth',
    };
  }
  const record = await resolveApiTokenRecord(token);
  if (!record) return null;
  return {
    userId: record.userId,
    credentialId: `token:${record.tokenId}`,
    clientName: record.name,
    scopes: record.scopes,
    authMethod: 'api_token',
  };
}

/**
 * Serves one MCP request for the owner of `token`. Stateless Streamable HTTP with JSON
 * responses: no session to keep between serverless invocations.
 */
export async function handleMcpRequest(request: Request, token: string | null): Promise<Response> {
  const actor = token
    ? await resolveMcpActor(token).catch((error: unknown) => {
        console.error('[mcp auth]', error);
        return null;
      })
    : null;
  const origin = publicOrigin(request);
  if (!actor) {
    const message = token ? 'The NeuroCards access token is invalid or expired' : 'Sign in to NeuroCards to use this connector';
    return jsonRpcError(401, `${message}. Reconnect the app, or create a token in NeuroCards → Settings → AI assistants.`, {
      'WWW-Authenticate': wwwAuthenticate(origin, message),
    });
  }

  // Stateless server: there is no standalone SSE stream to offer. The SDK would answer GET with
  // a 200 text/event-stream that ends as soon as this request's server closes, so clients
  // (Antigravity, the Go SDK) reconnect until "exceeded 5 retries without progress". The spec's
  // answer for "no GET stream here" is 405, which clients treat as final.
  if (request.method === 'GET') {
    return withCors(
      Response.json(
        { jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed: this server has no standalone SSE stream' }, id: null },
        { status: 405, headers: { Allow: 'POST, DELETE, OPTIONS' } },
      ),
    );
  }

  const server = buildNeuroCardsMcpServer(actor, origin, activityHooks());
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });

  try {
    await server.connect(transport);
    return withCors(await transport.handleRequest(request));
  } catch (error) {
    console.error('[mcp request]', error);
    return jsonRpcError(500, 'Internal error');
  } finally {
    // Stateless: the response is complete, so the per-request server can go.
    void server.close().catch(() => undefined);
  }
}

export function bearerToken(request: Request): string | null {
  const header = request.headers.get('authorization');
  return header?.startsWith('Bearer ') ? header.slice(7).trim() : null;
}
