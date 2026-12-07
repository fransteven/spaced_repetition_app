import { publicOrigin } from '@/lib/mcp/links';
import { oauthPreflight, publicJson } from '@/lib/oauth/http';
import { protectedResourceMetadata } from '@/lib/oauth/metadata';

// RFC 9728 metadata for the MCP endpoint, at the root and at the path-inserted URL.
export function GET(request: Request): Response {
  return publicJson(protectedResourceMetadata(publicOrigin(request)));
}

export function OPTIONS(): Response {
  return oauthPreflight();
}
