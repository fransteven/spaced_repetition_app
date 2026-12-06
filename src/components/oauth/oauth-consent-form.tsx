'use client';

import { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Check } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { OAuthConsentSchema, type OAuthAuthorizeParams, type OAuthConsentValues } from '@/lib/validations';
import { decideOAuthAction } from '@/app/actions/oauth-actions';

interface OAuthConsentFormProps {
  params: OAuthAuthorizeParams;
  /** Only offered when the app asked for write access. */
  canWrite: boolean;
}

const OPTIONS: { value: OAuthConsentValues['access']; title: string; detail: string }[] = [
  { value: 'read', title: 'Read only', detail: 'See your decks, cards, canvases and mind maps, and quiz you. It cannot change anything.' },
  {
    value: 'write',
    title: 'Read & write',
    detail: 'Also create and edit cards, decks, canvases and mind maps, and delete them after you confirm in the chat.',
  },
];

export function OAuthConsentForm({ params, canWrite }: OAuthConsentFormProps): React.JSX.Element {
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<'approve' | 'deny' | null>(null);
  const { control, handleSubmit } = useForm<OAuthConsentValues>({
    resolver: zodResolver(OAuthConsentSchema),
    // Least privilege by default.
    defaultValues: { access: 'read' },
  });

  const decide = async (values: OAuthConsentValues | null): Promise<void> => {
    setError(null);
    setPending(values ? 'approve' : 'deny');
    const result = await decideOAuthAction(params, values, values !== null);
    if (result.error || !result.data) {
      setError(result.error?.message ?? 'Could not connect the app. Try again.');
      setPending(null);
      return;
    }
    window.location.assign(result.data.redirectTo);
  };

  const options = OPTIONS.filter((option) => canWrite || option.value === 'read');

  return (
    <form onSubmit={handleSubmit((values) => decide(values))} className="space-y-5">
      <Controller
        control={control}
        name="access"
        render={({ field }) => (
          <div role="radiogroup" aria-label="What the app may do" className="space-y-3">
            {options.map((option) => {
              const selected = field.value === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => field.onChange(option.value)}
                  className={cn(
                    'flex w-full items-start gap-3 rounded-xl p-4 text-left transition-colors',
                    selected ? 'bg-primary-container text-on-primary-container' : 'bg-card text-on-surface hover:bg-surface-container-high',
                  )}
                >
                  <span
                    className={cn(
                      'mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full',
                      selected ? 'bg-primary text-on-primary' : 'bg-surface-container-high',
                    )}
                  >
                    {selected && <Check className="size-3.5" />}
                  </span>
                  <span>
                    <span className="block text-body-md font-semibold">{option.title}</span>
                    <span className="block text-body-sm opacity-80">{option.detail}</span>
                  </span>
                </button>
              );
            })}
          </div>
        )}
      />

      {error && <p className="rounded-lg bg-error-container p-2.5 text-body-sm text-on-error-container">{error}</p>}

      <div className="flex flex-col gap-2">
        <Button type="submit" size="lg" className="w-full" disabled={pending !== null}>
          {pending === 'approve' ? 'Connecting…' : 'Allow'}
        </Button>
        <Button type="button" variant="ghost" size="lg" className="w-full" disabled={pending !== null} onClick={() => void decide(null)}>
          {pending === 'deny' ? 'Cancelling…' : 'Cancel'}
        </Button>
      </div>
    </form>
  );
}
