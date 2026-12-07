import { createHash, randomBytes } from 'node:crypto';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

/**
 * MCP v2 end to end on the e2e database branch: flashcard CRUD, canvases, two-step deletion with undo,
 * and the OAuth flow a connector (ChatGPT, claude.ai, Gemini CLI) goes through.
 */

test.describe.configure({ mode: 'serial' });

interface RpcResult {
  status: number;
  body: { result?: { isError?: boolean; content: { text: string }[]; structuredContent: Record<string, unknown> }; error?: { message: string } };
}

function rpcClient(request: APIRequestContext, bearer: () => string) {
  let id = 0;
  return async (method: string, params: Record<string, unknown> = {}): Promise<RpcResult> => {
    id += 1;
    const response = await request.post('/api/mcp', {
      headers: {
        accept: 'application/json, text/event-stream',
        'content-type': 'application/json',
        authorization: `Bearer ${bearer()}`,
      },
      data: { jsonrpc: '2.0', id, method, params },
    });
    return { status: response.status(), body: await response.json() };
  };
}

async function createPersonalToken(page: Page, name: string): Promise<string> {
  await page.goto('/settings#ai-assistants');
  await page.getByLabel('Personal token').fill(name);
  await page.getByRole('button', { name: 'Create connection' }).click();
  const tokenField = page.locator('code', { hasText: /^nck_[A-Za-z0-9_-]{43}$/ }).first();
  await expect(tokenField).toBeVisible();
  return (await tokenField.textContent())?.trim() ?? '';
}

test('an assistant manages cards, a canvas and an undoable deletion', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chrome', 'API flow: one browser is enough');
  test.setTimeout(180_000);

  const token = await createPersonalToken(page, 'E2E MCP v2');
  const mcp = rpcClient(page.request, () => token);
  const call = async (name: string, args: Record<string, unknown>) => {
    const { body } = await mcp('tools/call', { name, arguments: args });
    expect(body.result, `${name}: ${JSON.stringify(body.error)}`).toBeDefined();
    expect(body.result?.isError, `${name}: ${body.result?.content[0]?.text}`).toBeFalsy();
    return body.result?.structuredContent ?? {};
  };

  // Cards: create a deck, skip a duplicate, search, edit, move.
  const deckName = `MCP e2e ${Date.now()}`;
  const deck = await call('create_deck', { name: deckName });
  const other = await call('create_deck', { name: `${deckName} (other)` });
  const created = await call('create_cards', {
    deck_id: deck.id,
    cards: [
      { front: 'What does EC2 provide?', back: 'Virtual servers', tags: ['aws'] },
      { front: 'what does ec2 provide', back: 'Duplicate' },
      { front: 'What is S3?', back: 'Object storage', tags: ['aws'] },
    ],
  });
  expect(created.created).toHaveLength(2);
  expect(created.skipped).toHaveLength(1);

  const found = await call('search_cards', { query: 'object storage', include_back: true });
  const s3 = (found.cards as { id: string; front: string }[]).find((card) => card.front === 'What is S3?');
  expect(s3).toBeDefined();
  await call('update_cards', { cards: [{ id: s3?.id, back: 'Object storage service' }] });
  await call('move_cards', { card_ids: [s3?.id], deck_id: other.id });
  const card = await call('get_card', { id: s3?.id });
  expect(card).toMatchObject({ deck_id: other.id, back: 'Object storage service', schedule: { state: 'new' } });

  // Canvas: saved through MCP, shown in the app.
  const canvas = await call('create_canvas', {
    title: 'MCP e2e canvas',
    html: '<!DOCTYPE html><html><head><title>Handshake</title></head><body><h1 id="t">SYN</h1><script>document.getElementById("t").textContent="SYN-ACK"</script></body></html>',
    deck_id: deck.id,
  });
  await page.goto(new URL(String(canvas.url)).pathname);
  await expect(page.frameLocator('iframe').getByRole('heading', { name: 'SYN-ACK' })).toBeVisible();
  await call('prepare_delete_canvas', { canvas_id: canvas.id }).then(async (draft) =>
    call('commit_delete', { draft_id: draft.draft_id, expected_name: draft.expected_name, expected_count: draft.expected_count, user_confirmed: true }),
  );

  // Deletion: preview, refused without confirmation, refused with the wrong count, done, undone.
  const draft = await call('prepare_delete_deck', { deck_id: deck.id });
  expect(draft).toMatchObject({ status: 'ready', expected_name: deckName, expected_count: 1 });
  const unconfirmed = await call('commit_delete', { draft_id: draft.draft_id, expected_name: deckName, expected_count: 1, user_confirmed: false });
  expect(unconfirmed.status).toBe('confirmation_required');
  const mismatch = await call('commit_delete', { draft_id: draft.draft_id, expected_name: deckName, expected_count: 5, user_confirmed: true });
  expect(mismatch.status).toBe('mismatch');
  const deleted = await call('commit_delete', { draft_id: draft.draft_id, expected_name: deckName.toUpperCase(), expected_count: 1, user_confirmed: true });
  expect(deleted.status).toBe('deleted');
  const again = await call('commit_delete', { draft_id: draft.draft_id, expected_name: deckName, expected_count: 1, user_confirmed: true });
  expect(again.status).toBe('already_deleted');

  const { body: gone } = await mcp('tools/call', { name: 'get_deck', arguments: { deck_id: deck.id } });
  expect(gone.result?.isError).toBe(true);

  const restored = await call('undo_delete', { draft_id: draft.draft_id });
  expect(restored).toMatchObject({ status: 'restored', restored: { decks: 1, cards: 1 } });
  const back = await call('get_deck', { deck_id: deck.id });
  expect(back).toMatchObject({ id: deck.id, name: deckName, total_cards: 1 });

  // Every call is in the activity log.
  await page.goto('/settings#ai-assistants');
  await expect(page.getByText('Recent activity')).toBeVisible();
  await expect(page.locator('code', { hasText: 'undo_delete' }).first()).toBeVisible();
});

test('a connector signs in with OAuth and gets only the access it was granted', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chrome', 'API flow: one browser is enough');
  test.setTimeout(120_000);

  // Discovery from the 401.
  const anonymous = await page.request.post('/api/mcp', {
    headers: { accept: 'application/json, text/event-stream', 'content-type': 'application/json' },
    data: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
  });
  expect(anonymous.status()).toBe(401);
  expect(anonymous.headers()['www-authenticate']).toContain('/.well-known/oauth-protected-resource/api/mcp');
  const resource = await (await page.request.get('/.well-known/oauth-protected-resource/api/mcp')).json();
  const server = await (await page.request.get('/.well-known/oauth-authorization-server')).json();
  expect(resource.authorization_servers).toEqual([server.issuer]);

  // Dynamic registration of a loopback client (like Claude Code or Gemini CLI).
  const redirectUri = 'http://127.0.0.1:7777/callback';
  const registration = await page.request.post('/api/oauth/register', {
    data: { client_name: 'E2E CLI', redirect_uris: [redirectUri], token_endpoint_auth_method: 'none' },
  });
  expect(registration.status()).toBe(201);
  const { client_id: clientId } = await registration.json();
  expect((await page.request.post('/api/oauth/register', { data: { redirect_uris: ['https://evil.example/cb'] } })).status()).toBe(400);

  // Consent: Read only is the default.
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const authorize = new URL(server.authorization_endpoint);
  authorize.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    scope: 'mcp:read mcp:write',
    state: 'xyz',
    resource: resource.resource,
  }).toString();

  let callback: URL | null = null;
  await page.route('http://127.0.0.1:7777/**', async (route) => {
    callback = new URL(route.request().url());
    await route.fulfill({ status: 200, body: 'ok' });
  });
  await page.goto(`${authorize.pathname}${authorize.search}`);
  await expect(page.getByRole('heading', { name: 'Connect E2E CLI' })).toBeVisible();
  await expect(page.getByRole('radio', { name: /Read only/ })).toHaveAttribute('aria-checked', 'true');
  await page.getByRole('button', { name: 'Allow' }).click();
  await expect.poll(() => callback?.searchParams.get('code') ?? null).not.toBeNull();
  const received = callback as URL | null;
  expect(received?.searchParams.get('state')).toBe('xyz');
  const code = received?.searchParams.get('code') ?? '';

  const token = async (form: Record<string, string>) => {
    const response = await page.request.post('/api/oauth/token', { form });
    return { status: response.status(), body: await response.json() };
  };
  const exchanged = await token({ grant_type: 'authorization_code', code, code_verifier: verifier, client_id: clientId, redirect_uri: redirectUri });
  expect(exchanged.status).toBe(200);
  expect(exchanged.body.scope).toBe('mcp:read');
  const replay = await token({ grant_type: 'authorization_code', code, code_verifier: verifier, client_id: clientId, redirect_uri: redirectUri });
  expect(replay.body.error).toBe('invalid_grant');

  let access: string = exchanged.body.access_token;
  const mcp = rpcClient(page.request, () => access);
  expect((await mcp('tools/list')).status).toBe(200);
  const write = await mcp('tools/call', { name: 'create_deck', arguments: { name: 'MCP e2e oauth' } });
  expect(write.body.result?.isError).toBe(true);
  expect(write.body.result?.content[0].text).toContain('read-only');

  await page.goto('/settings#ai-assistants');
  await expect(page.getByText('E2E CLI', { exact: true })).toBeVisible();

  // Refresh rotates; reusing the old refresh token revokes the whole grant.
  const refreshed = await token({ grant_type: 'refresh_token', refresh_token: exchanged.body.refresh_token, client_id: clientId });
  expect(refreshed.status).toBe(200);
  access = refreshed.body.access_token;
  expect((await mcp('tools/list')).status).toBe(200);
  const reused = await token({ grant_type: 'refresh_token', refresh_token: exchanged.body.refresh_token, client_id: clientId });
  expect(reused.body.error).toBe('invalid_grant');
  expect((await mcp('tools/list')).status).toBe(401);
});
