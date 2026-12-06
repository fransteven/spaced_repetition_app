import { oauthJson, oauthPreflight, readParams } from '@/lib/oauth/http';
import { revokeToken } from '@/lib/services/oauth-service';

// RFC 7009: always 200, so the response never tells whether a token existed.
export async function POST(request: Request): Promise<Response> {
  const params = await readParams(request);
  try {
    await revokeToken(params.token, params.client_id);
  } catch (error) {
    console.error('[POST /api/oauth/revoke]', error);
  }
  return oauthJson({});
}

export function OPTIONS(): Response {
  return oauthPreflight();
}
