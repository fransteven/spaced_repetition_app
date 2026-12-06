import { publicOrigin } from '@/lib/mcp/links';
import { oauthPreflight, publicJson } from '@/lib/oauth/http';
import { authorizationServerMetadata } from '@/lib/oauth/metadata';

// RFC 8414 metadata (also served at the aliases some MCP clients probe).
export function GET(request: Request): Response {
  return publicJson(authorizationServerMetadata(publicOrigin(request)));
}

export function OPTIONS(): Response {
  return oauthPreflight();
}
