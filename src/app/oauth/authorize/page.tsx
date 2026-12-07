import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';

import { AuthShell } from '@/components/auth/auth-shell';
import { OAuthConsentForm } from '@/components/oauth/oauth-consent-form';
import { appOrigin } from '@/lib/app-origin';
import { auth } from '@/lib/auth';
import { redirectWith, validateAuthorizeRequest } from '@/lib/services/oauth-service';
import { OAuthAuthorizeParamsSchema } from '@/lib/validations';

export const metadata: Metadata = {
  title: 'Connect an app — NeuroCards',
  description: 'Allow an AI assistant to use your NeuroCards account.',
};

// Lives outside the (auth) group on purpose: that layout sends signed-in users to "/".
export default async function OAuthAuthorizePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const raw = await searchParams;
  const flat = Object.fromEntries(Object.entries(raw).map(([key, value]) => [key, Array.isArray(value) ? value[0] : value]));
  const parsed = OAuthAuthorizeParamsSchema.safeParse(flat);
  if (!parsed.success) return <ErrorCard message="This connection request is malformed. Start again from the app." />;

  const origin = await appOrigin();
  const validation = await validateAuthorizeRequest(parsed.data, origin);
  if (!validation.ok) {
    if (validation.redirectable) {
      redirect(redirectWith(validation.redirectUri, { error: validation.error, error_description: validation.description, state: validation.state }));
    }
    return <ErrorCard message={validation.error} />;
  }

  const session = await auth();
  if (!session?.user?.id) {
    const query = new URLSearchParams(Object.entries(parsed.data).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
    redirect(`/login?callbackUrl=${encodeURIComponent(`/oauth/authorize?${query.toString()}`)}`);
  }

  const { request } = validation;
  return (
    <AuthShell
      title={`Connect ${request.clientName}`}
      subtitle={`It will be able to use your NeuroCards account as ${session.user.email ?? 'you'}.`}
      footerPrompt={
        <p className="text-body-sm text-on-surface-variant">
          You can disconnect it any time in{' '}
          <Link href="/settings#ai-assistants" className="font-semibold text-primary hover:underline">
            Settings
          </Link>
          .
        </p>
      }
      valueProposition={`After you continue you go back to ${new URL(request.redirectUri).host}.`}
    >
      <OAuthConsentForm params={parsed.data} canWrite={request.scopes.includes('mcp:write')} />
    </AuthShell>
  );
}

function ErrorCard({ message }: { message: string }): React.JSX.Element {
  return (
    <AuthShell
      title="Can't connect"
      subtitle={message}
      footerPrompt={
        <Link href="/" className="text-body-sm font-semibold text-primary hover:underline">
          Go to NeuroCards
        </Link>
      }
    >
      <p className="text-center text-body-md text-on-surface-variant">Nothing was shared. Go back to the app and connect NeuroCards again.</p>
    </AuthShell>
  );
}
