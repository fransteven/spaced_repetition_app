import { publicOrigin } from '@/lib/mcp/links';
import { oauthFailure, oauthJson, oauthPreflight, readParams } from '@/lib/oauth/http';
import { exchangeCode, refreshTokens } from '@/lib/services/oauth-service';

export async function POST(request: Request): Promise<Response> {
  const params = await readParams(request);
  try {
    if (params.grant_type === 'authorization_code') {
      return oauthJson(await exchangeCode(params, publicOrigin(request)));
    }
    if (params.grant_type === 'refresh_token') {
      return oauthJson(await refreshTokens(params));
    }
    return oauthJson({ error: 'unsupported_grant_type', error_description: 'Use authorization_code or refresh_token' }, 400);
  } catch (error) {
    return oauthFailure(error, '[POST /api/oauth/token]');
  }
}

export function OPTIONS(): Response {
  return oauthPreflight();
}
