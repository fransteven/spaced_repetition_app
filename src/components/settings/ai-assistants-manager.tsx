'use client';

import { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { formatDistanceToNow } from 'date-fns';
import { Check, Copy, KeyRound, TriangleAlert } from 'lucide-react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogDescription,
  DialogPopup,
  DialogPortal,
  DialogTitle,
} from '@/components/ui/dialog';
import { Surface } from '@/components/primitives/surface';
import { SectionHeading } from '@/components/primitives/section-heading';
import { FilterChip } from '@/components/primitives/filter-chip';
import { Pill } from '@/components/primitives/pill';
import { CreateApiTokenSchema, type CreateApiTokenValues } from '@/lib/validations';
import type { ApiTokenSummary } from '@/lib/services/api-token-service';
import type { ActivityItem } from '@/lib/services/mcp-activity-service';
import type { ConnectedApp } from '@/lib/services/oauth-service';
import { revokeConnectedAppAction } from '@/app/actions/oauth-actions';
import { createApiTokenAction, revokeApiTokenAction } from '@/app/actions/mind-map-actions';

interface AiAssistantsManagerProps {
  initialTokens: ApiTokenSummary[];
  /** Latest MCP tool calls across every connection. */
  activity: ActivityItem[];
  /** Apps connected with OAuth (sign in + Allow). */
  connectedApps: ConnectedApp[];
  /** Base MCP endpoint, e.g. https://app.example.com/api/mcp */
  mcpUrl: string;
}

type Client = 'claude' | 'claude-code' | 'chatgpt' | 'gemini';

const CLIENT_LABELS: Record<Client, string> = {
  claude: 'Claude app',
  'claude-code': 'Claude Code',
  chatgpt: 'ChatGPT',
  gemini: 'Gemini CLI',
};

const ACCESS_OPTIONS: { value: CreateApiTokenValues['access']; label: string; hint: string }[] = [
  { value: 'write', label: 'Read & write', hint: 'Create, edit and (after your confirmation) delete cards, decks, canvases and mind maps.' },
  { value: 'read', label: 'Read only', hint: 'Look things up and quiz you, but change nothing.' },
];

const STATUS_LABELS: Record<ActivityItem['status'], string> = {
  ok: 'Done',
  error: 'Failed',
  blocked: 'Blocked',
  rate_limited: 'Too fast',
};

function isReadOnly(scopes: string[]): boolean {
  return !scopes.includes('mcp:write');
}

export function AiAssistantsManager({ initialTokens, activity, connectedApps, mcpUrl }: AiAssistantsManagerProps): React.JSX.Element {
  const [tokens, setTokens] = useState(initialTokens);
  const [created, setCreated] = useState<{ token: string; name: string; readOnly: boolean } | null>(null);
  const [client, setClient] = useState<Client>('claude');
  const [revoking, setRevoking] = useState<ApiTokenSummary | null>(null);
  const [apps, setApps] = useState(connectedApps);
  const [disconnecting, setDisconnecting] = useState<string | null>(null);

  const disconnect = async (app: ConnectedApp): Promise<void> => {
    setDisconnecting(app.id);
    const result = await revokeConnectedAppAction(app.id);
    setDisconnecting(null);
    if (result.error) {
      toast.error(result.error.message);
      return;
    }
    setApps((current) => current.filter((item) => item.id !== app.id));
    toast.success(`"${app.client_name}" is disconnected`);
  };
  const isLocal = /\/\/(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(mcpUrl);

  const {
    register,
    control,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting },
  } = useForm<CreateApiTokenValues>({ resolver: zodResolver(CreateApiTokenSchema), defaultValues: { name: '', access: 'write' } });

  const onSubmit = async (values: CreateApiTokenValues): Promise<void> => {
    const result = await createApiTokenAction(values);
    if (result.error || !result.data) {
      toast.error(result.error?.message ?? 'Could not create the connection');
      return;
    }
    const { token, record } = result.data;
    setTokens((current) => [record, ...current]);
    setCreated({ token, name: record.name, readOnly: isReadOnly(record.scopes) });
    reset({ name: '', access: values.access });
  };

  const revoke = async (token: ApiTokenSummary): Promise<void> => {
    const result = await revokeApiTokenAction(token.id);
    if (result.error) {
      toast.error(result.error.message);
      return;
    }
    setTokens((current) => current.filter((item) => item.id !== token.id));
    setRevoking(null);
    toast.success(`"${token.name}" can no longer reach your account`);
  };

  const connectorUrl = created ? `${mcpUrl}/${created.token}` : `${mcpUrl}/<your-token>`;
  const token = created?.token ?? '<your-token>';

  return (
    <section id="ai-assistants" className="scroll-mt-28">
      <SectionHeading
        title="AI assistants"
        description="Let Claude, ChatGPT or Gemini create and organize flashcards, mind maps and HTML canvases in NeuroCards through MCP. Each connection gets its own token; revoke it at any time."
      />

      <div className="space-y-4 sm:space-y-6">
        <Surface tone="card" className="p-5 sm:p-6">
          <form onSubmit={handleSubmit(onSubmit)} className="flex flex-col gap-3 sm:flex-row sm:items-end">
            <div className="flex flex-1 flex-col gap-2">
              <Label htmlFor="api-token-name">Personal token (for apps without sign-in)</Label>
              <Input id="api-token-name" placeholder="e.g. Claude on my laptop" aria-invalid={Boolean(errors.name)} {...register('name')} />
              {errors.name && <p className="text-body-sm text-destructive">{errors.name.message}</p>}
            </div>
            <Button type="submit" size="lg" disabled={isSubmitting}>
              <KeyRound data-icon="inline-start" />
              {isSubmitting ? 'Creating…' : 'Create connection'}
            </Button>
          </form>
          <Controller
            control={control}
            name="access"
            render={({ field }) => (
              <div className="mt-4 space-y-2">
                <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="What this connection may do">
                  {ACCESS_OPTIONS.map((option) => (
                    <FilterChip
                      key={option.value}
                      type="button"
                      role="radio"
                      aria-checked={field.value === option.value}
                      active={field.value === option.value}
                      onClick={() => field.onChange(option.value)}
                    >
                      {option.label}
                    </FilterChip>
                  ))}
                </div>
                <p className="text-body-sm text-on-surface-variant">
                  {ACCESS_OPTIONS.find((option) => option.value === field.value)?.hint}
                </p>
              </div>
            )}
          />

          {created && (
            <div className="mt-5 animate-pop-in space-y-3 rounded-xl bg-surface-container-low p-4 sm:p-5">
              <p className="flex items-start gap-2 text-body-sm font-semibold text-on-surface">
                <TriangleAlert className="mt-0.5 size-4 shrink-0 text-tertiary" />
                Copy it now: “{created.name}” will not be shown again. Anyone with this URL can{' '}
                {created.readOnly ? 'read' : 'read and change'} your decks, cards, canvases and mind maps.
              </p>
              <CopyField label="Connector URL (Claude app, ChatGPT)" value={connectorUrl} />
              <CopyField label="Token only (Authorization: Bearer …)" value={created.token} />
            </div>
          )}
        </Surface>

        <Surface tone="panel" className="p-5 sm:p-6">
          <h3 className="mb-4 text-headline-sm text-on-surface">How to connect</h3>
          <div className="mb-5 flex flex-wrap gap-2" role="tablist" aria-label="AI assistant">
            {(Object.keys(CLIENT_LABELS) as Client[]).map((key) => (
              <FilterChip key={key} role="tab" aria-selected={client === key} active={client === key} onClick={() => setClient(key)}>
                {CLIENT_LABELS[key]}
              </FilterChip>
            ))}
          </div>

          <div className="mb-5">
            <CopyField label="Server URL" value={mcpUrl} />
          </div>

          {client === 'claude' && (
            <Steps
              items={[
                'Open claude.ai (or Claude Desktop) → Settings → Connectors → Add custom connector.',
                'Name it “NeuroCards”, paste the server URL above and press Connect.',
                'Sign in to NeuroCards, choose Read only or Read & write, and press Allow.',
                'In a chat, enable NeuroCards in the tools menu and ask: “Make flashcards about … in my NeuroCards deck” or “Explain … with a canvas and save it to NeuroCards”.',
              ]}
            />
          )}
          {client === 'claude-code' && (
            <div className="space-y-3">
              <p className="text-body-md text-on-surface-variant">
                Run once in a terminal, then type <code>/mcp</code> in Claude Code and choose Authenticate:
              </p>
              <CopyField label="Command" value={`claude mcp add --transport http neurocards ${mcpUrl}`} />
              <p className="text-body-sm text-on-surface-variant">With a personal token instead (no browser sign-in):</p>
              <CopyField
                label="Command with token"
                value={`claude mcp add --transport http neurocards ${mcpUrl} --header "Authorization: Bearer ${token}"`}
              />
            </div>
          )}
          {client === 'gemini' && (
            <div className="space-y-3">
              <p className="text-body-md text-on-surface-variant">
                Add this to <code>~/.gemini/settings.json</code>, then run <code>/mcp auth neurocards</code> in Gemini CLI and sign in:
              </p>
              <CopyField label="settings.json" value={JSON.stringify({ mcpServers: { neurocards: { httpUrl: mcpUrl } } })} />
              <p className="text-body-sm text-on-surface-variant">With a personal token instead:</p>
              <CopyField
                label="settings.json with token"
                value={JSON.stringify({ mcpServers: { neurocards: { httpUrl: mcpUrl, headers: { Authorization: `Bearer ${token}` } } } })}
              />
              <p className="text-body-sm text-on-surface-variant">
                On gemini.google.com there are no custom connectors yet: ask Gemini for the canvas, copy its code and use Paste HTML in Mind maps → Canvases.
              </p>
            </div>
          )}
          {client === 'chatgpt' && (
            <Steps
              items={[
                'In ChatGPT open Settings → Apps & Connectors → Advanced settings and turn on Developer mode.',
                'Back in Apps & Connectors choose Create, name it “NeuroCards”, paste the server URL above and pick OAuth.',
                'Sign in to NeuroCards, choose what ChatGPT may do and press Allow.',
                'In a chat, add NeuroCards from the + menu (Developer mode) and ask for flashcards, a canvas or a mind map. Approve each change when asked.',
              ]}
            />
          )}

          {!created && (
            <p className="mt-4 text-body-sm text-on-surface-variant">
              Apps that cannot sign in can use a personal token instead: create one above. The token URL (<code className="break-all">{connectorUrl}</code>) is a legacy option; treat it as a password.
            </p>
          )}
          {isLocal && (
            <p className="mt-3 text-body-sm text-on-surface-variant">
              This is a local address. Claude Code can use it, but claude.ai and ChatGPT need your deployed HTTPS URL.
            </p>
          )}
        </Surface>

        {apps.length > 0 && (
          <Surface tone="card" className="p-5 sm:p-6">
            <h3 className="mb-4 text-headline-sm text-on-surface">Connected apps</h3>
            <ul className="space-y-3">
              {apps.map((app) => (
                <li key={app.id} className="flex flex-col gap-3 rounded-xl bg-surface-container-low p-4 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <div className="flex min-w-0 items-center gap-2">
                      <p className="truncate text-body-md font-semibold text-on-surface">{app.client_name}</p>
                      <Pill tone={isReadOnly(app.scopes) ? 'outline' : 'primary'}>{isReadOnly(app.scopes) ? 'Read only' : 'Read & write'}</Pill>
                    </div>
                    <p className="text-body-sm text-on-surface-variant">
                      connected {formatDistanceToNow(app.created_at, { addSuffix: true })} ·{' '}
                      {app.last_used_at ? `used ${formatDistanceToNow(app.last_used_at, { addSuffix: true })}` : 'never used'}
                    </p>
                  </div>
                  <Button type="button" variant="destructive" size="lg" disabled={disconnecting === app.id} onClick={() => void disconnect(app)}>
                    {disconnecting === app.id ? 'Disconnecting…' : 'Disconnect'}
                  </Button>
                </li>
              ))}
            </ul>
          </Surface>
        )}

        {tokens.length > 0 && (
          <Surface tone="card" className="p-5 sm:p-6">
            <h3 className="mb-4 text-headline-sm text-on-surface">Personal tokens</h3>
            <ul className="space-y-3">
              {tokens.map((item) => (
                <li key={item.id} className="flex flex-col gap-3 rounded-xl bg-surface-container-low p-4 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <div className="flex min-w-0 items-center gap-2">
                      <p className="truncate text-body-md font-semibold text-on-surface">{item.name}</p>
                      <Pill tone={isReadOnly(item.scopes) ? 'outline' : 'primary'}>{isReadOnly(item.scopes) ? 'Read only' : 'Read & write'}</Pill>
                    </div>
                    <p className="text-body-sm text-on-surface-variant">
                      <code>{item.token_prefix}…</code> · created {formatDistanceToNow(item.created_at, { addSuffix: true })} ·{' '}
                      {item.last_used_at ? `used ${formatDistanceToNow(item.last_used_at, { addSuffix: true })}` : 'never used'}
                    </p>
                  </div>
                  <Button type="button" variant="destructive" size="lg" onClick={() => setRevoking(item)}>
                    Revoke
                  </Button>
                </li>
              ))}
            </ul>
          </Surface>
        )}

        {activity.length > 0 && (
          <Surface tone="card" className="p-5 sm:p-6">
            <h3 className="mb-1 text-headline-sm text-on-surface">Recent activity</h3>
            <p className="mb-4 text-body-sm text-on-surface-variant">The last {activity.length} actions AI assistants took in your account.</p>
            <ul className="space-y-2">
              {activity.map((entry) => (
                <li key={entry.id} className="flex flex-col gap-1 rounded-xl bg-surface-container-low px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                  <div className="flex min-w-0 items-center gap-2">
                    <code className="truncate text-body-sm font-semibold text-on-surface">{entry.tool}</code>
                    <Pill tone={entry.status === 'ok' ? 'neutral' : 'error'}>{STATUS_LABELS[entry.status]}</Pill>
                  </div>
                  <p className="truncate text-body-sm text-on-surface-variant" title={entry.error ?? undefined}>
                    {entry.client_name} · {formatDistanceToNow(entry.created_at, { addSuffix: true })}
                  </p>
                </li>
              ))}
            </ul>
          </Surface>
        )}
      </div>

      <Dialog open={revoking !== null} onOpenChange={(open) => !open && setRevoking(null)}>
        <DialogPortal>
          <DialogBackdrop />
          <DialogPopup>
            <DialogTitle>Revoke connection</DialogTitle>
            <DialogDescription>
              <strong>{revoking?.name}</strong> will stop working immediately. Cards and mind maps it created stay in your account.
            </DialogDescription>
            <div className="flex items-center justify-end gap-3">
              <DialogClose className="px-4 py-2 text-sm font-semibold text-muted-foreground transition-colors hover:text-foreground">
                Cancel
              </DialogClose>
              <Button type="button" variant="destructive" onClick={() => revoking && void revoke(revoking)}>
                Revoke
              </Button>
            </div>
          </DialogPopup>
        </DialogPortal>
      </Dialog>
    </section>
  );
}

function Steps({ items }: { items: React.ReactNode[] }): React.JSX.Element {
  return (
    <ol className="space-y-3">
      {items.map((item, index) => (
        <li key={index} className="flex gap-3 text-body-md text-on-surface">
          <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-label-md tabular text-primary">
            {index + 1}
          </span>
          <span className="pt-0.5">{item}</span>
        </li>
      ))}
    </ol>
  );
}

function CopyField({ label, value }: { label: string; value: string }): React.JSX.Element {
  const [copied, setCopied] = useState(false);
  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error('Could not copy to the clipboard');
    }
  };
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-label-md text-on-surface-variant">{label}</span>
      <div className="flex items-center gap-2 rounded-lg bg-card p-1 pl-3">
        <code className="min-w-0 flex-1 truncate text-body-sm text-on-surface" title={value}>
          {value}
        </code>
        <Button type="button" variant="ghost" size="icon-lg" aria-label={`Copy ${label}`} onClick={() => void copy()}>
          {copied ? <Check className="text-primary" /> : <Copy />}
        </Button>
      </div>
    </div>
  );
}
