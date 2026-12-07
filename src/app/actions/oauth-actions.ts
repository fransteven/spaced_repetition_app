'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';

import { appOrigin } from '@/lib/app-origin';
import { auth } from '@/lib/auth';
import { scopesForAccess } from '@/lib/services/api-token-service';
import {
  approveAuthorization,
  redirectWith,
  revokeConnectedApp,
  validateAuthorizeRequest,
} from '@/lib/services/oauth-service';
import { ServiceError } from '@/lib/services/service-error';
import { OAuthAuthorizeParamsSchema, OAuthConsentSchema } from '@/lib/validations';
import type { ActionResult } from '@/app/actions/mind-map-actions';

function failure(code: 'UNAUTHORIZED' | 'VALIDATION_ERROR' | 'INTERNAL_ERROR', message: string): ActionResult<never> {
  return { data: null, error: { code, message } };
}

/**
 * The consent screen's answer. The authorization request is validated again here: nothing the
 * browser sends is trusted, and the code only goes to a redirect URI registered by that client.
 */
export async function decideOAuthAction(
  rawParams: unknown,
  rawConsent: unknown,
  approved: boolean,
): Promise<ActionResult<{ redirectTo: string }>> {
  const session = await auth();
  if (!session?.user?.id) return failure('UNAUTHORIZED', 'Sign in again to continue');
  const params = OAuthAuthorizeParamsSchema.safeParse(rawParams);
  if (!params.success) return failure('VALIDATION_ERROR', 'Invalid authorization request');

  try {
    const origin = await appOrigin();
    const validation = await validateAuthorizeRequest(params.data, origin);
    if (!validation.ok) {
      return validation.redirectable
        ? { data: { redirectTo: redirectWith(validation.redirectUri, { error: validation.error, error_description: validation.description, state: validation.state }) }, error: null }
        : failure('VALIDATION_ERROR', validation.error);
    }
    if (!approved) {
      return {
        data: { redirectTo: redirectWith(validation.request.redirectUri, { error: 'access_denied', state: validation.request.state, iss: origin }) },
        error: null,
      };
    }
    const consent = OAuthConsentSchema.safeParse(rawConsent);
    if (!consent.success) return failure('VALIDATION_ERROR', 'Choose what the app may do');
    const redirectTo = await approveAuthorization(session.user.id, validation.request, scopesForAccess(consent.data.access), origin);
    return { data: { redirectTo }, error: null };
  } catch (error) {
    if (error instanceof ServiceError) return failure('VALIDATION_ERROR', error.message);
    console.error('[decideOAuthAction]', error);
    return failure('INTERNAL_ERROR', 'Could not connect the app. Try again.');
  }
}

export async function revokeConnectedAppAction(grantId: unknown): Promise<ActionResult<{ id: string }>> {
  const session = await auth();
  if (!session?.user?.id) return failure('UNAUTHORIZED', 'Not authenticated');
  const id = z.guid().safeParse(grantId);
  if (!id.success) return failure('VALIDATION_ERROR', 'Invalid app');
  try {
    await revokeConnectedApp(session.user.id, id.data);
    revalidatePath('/settings');
    return { data: { id: id.data }, error: null };
  } catch (error) {
    if (error instanceof ServiceError) {
      return { data: null, error: { code: error.code === 'FORBIDDEN' ? 'NOT_FOUND' : error.code, message: error.code === 'FORBIDDEN' ? 'Connected app not found' : error.message } };
    }
    console.error('[revokeConnectedAppAction]', error);
    return failure('INTERNAL_ERROR', 'Could not disconnect the app');
  }
}
