/** Who is calling the NeuroCards MCP server, resolved from the bearer credential. */

export const MCP_SCOPES = ['mcp:read', 'mcp:write'] as const;
export type McpScope = (typeof MCP_SCOPES)[number];

/** What a tool needs: `read` is enough for lookups, `write` for anything that changes data. */
export type ToolAccess = 'read' | 'write';

export interface McpActor {
  userId: string;
  /** `token:<api_tokens.id>` or `oauth:<oauth_grants.id>`: used for activity logs and rate limits. */
  credentialId: string;
  /** Token name or OAuth client name, shown in Settings → AI assistants. */
  clientName: string;
  scopes: McpScope[];
  authMethod: 'api_token' | 'oauth';
}

export function isMcpScope(value: string): value is McpScope {
  return (MCP_SCOPES as readonly string[]).includes(value);
}

export function actorCan(actor: McpActor, access: ToolAccess): boolean {
  if (access === 'write') return actor.scopes.includes('mcp:write');
  // Write access implies read access.
  return actor.scopes.includes('mcp:read') || actor.scopes.includes('mcp:write');
}
