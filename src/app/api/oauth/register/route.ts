import { publicOrigin } from '@/lib/mcp/links';
import { clientIp, oauthFailure, oauthJson, oauthPreflight } from '@/lib/oauth/http';
import { registerClient, type RegistrationInput } from '@/lib/services/oauth-service';

// Dynamic client registration (RFC 7591) for public MCP clients.
export async function POST(request: Request): Promise<Response> {
  const body: unknown = await request.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return oauthJson({ error: 'invalid_client_metadata', error_description: 'Send the client metadata as a JSON object' }, 400);
  }
  const input: RegistrationInput = body;
  try {
    return oauthJson(await registerClient(input, publicOrigin(request), clientIp(request)), 201);
  } catch (error) {
    return oauthFailure(error, '[POST /api/oauth/register]');
  }
}

export function OPTIONS(): Response {
  return oauthPreflight();
}
