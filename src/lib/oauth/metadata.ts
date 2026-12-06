import { MCP_SCOPES } from '@/lib/mcp/actor';

/** Public OAuth metadata for the MCP endpoint (RFC 9728 + RFC 8414). `origin` has no trailing slash. */

export const MCP_RESOURCE_PATH = '/api/mcp';

export function mcpResource(origin: string): string {
  return `${origin}${MCP_RESOURCE_PATH}`;
}

export function protectedResourceMetadata(origin: string): Record<string, unknown> {
  return {
    resource: mcpResource(origin),
    authorization_servers: [origin],
    scopes_supported: [...MCP_SCOPES],
    bearer_methods_supported: ['header'],
    resource_name: 'NeuroCards',
    resource_documentation: `${origin}/settings#ai-assistants`,
  };
}

export function authorizationServerMetadata(origin: string): Record<string, unknown> {
  return {
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/api/oauth/token`,
    registration_endpoint: `${origin}/api/oauth/register`,
    revocation_endpoint: `${origin}/api/oauth/revoke`,
    scopes_supported: [...MCP_SCOPES],
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    revocation_endpoint_auth_methods_supported: ['none'],
    service_documentation: `${origin}/settings#ai-assistants`,
  };
}

/** The 401 challenge that lets MCP clients discover OAuth (RFC 9728 §5.1). */
export function wwwAuthenticate(origin: string, description: string): string {
  const safe = description.replace(/["\\]/g, '');
  return [
    'Bearer error="invalid_token"',
    `error_description="${safe}"`,
    `scope="${MCP_SCOPES.join(' ')}"`,
    `resource_metadata="${origin}/.well-known/oauth-protected-resource${MCP_RESOURCE_PATH}"`,
  ].join(', ');
}

export const PUBLIC_CORS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, Mcp-Protocol-Version',
  'Access-Control-Max-Age': '86400',
};
