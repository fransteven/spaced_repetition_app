import { beforeEach, describe, expect, it, vi } from 'vitest';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const MAP_ID = '22222222-2222-4222-8222-222222222222';
const VALID_TOKEN = `nck_${'a'.repeat(43)}`;
const READ_ONLY_TOKEN = `nck_${'r'.repeat(43)}`;

const DECK_ID = '33333333-3333-4333-8333-333333333333';
// Written by hand-made SQL: valid Postgres uuid, not RFC 9562 (version digit "e").
const LEGACY_CARD_ID = '4a587baa-bd0f-e5ba-ae53-425ce692bad6';

const createMindMap = vi.fn();
const getMindMapForUser = vi.fn();
const createCardsForUser = vi.fn();
const updateCardForUser = vi.fn();
const updateCardsForUser = vi.fn();
const moveCardsForUser = vi.fn();
const listCardsPageForUser = vi.fn();
const getDeckFrontIndex = vi.fn();
const getDeckDetailForUser = vi.fn();

vi.mock('@/lib/services/api-token-service', () => ({
  resolveApiTokenRecord: async (token: string) => {
    if (token === VALID_TOKEN) return { userId: USER_ID, tokenId: 'token-1', name: 'Claude', scopes: ['mcp:read', 'mcp:write'] };
    if (token === READ_ONLY_TOKEN) return { userId: USER_ID, tokenId: 'token-2', name: 'Reader', scopes: ['mcp:read'] };
    return null;
  },
}));

const countRecentWrites = vi.fn();
const recordActivity = vi.fn();

vi.mock('@/lib/services/mcp-activity-service', () => ({
  WRITE_LIMIT_PER_MINUTE: 60,
  countRecentWrites: (...args: unknown[]) => countRecentWrites(...args),
  recordActivity: (...args: unknown[]) => recordActivity(...args),
}));

vi.mock('@/lib/services/mind-map-service', () => ({
  createMindMap: (...args: unknown[]) => createMindMap(...args),
  getMindMapForUser: (...args: unknown[]) => getMindMapForUser(...args),
  listMindMaps: async () => [],
  updateMindMap: vi.fn(),
}));

vi.mock('@/lib/services/deck-service', () => ({
  listDecksForUser: async () => [{ id: DECK_ID, name: 'AWS', total_cards: 2, due_count: 1 }],
  createDeckForUser: vi.fn(),
  getDeckDetailForUser: (...args: unknown[]) => getDeckDetailForUser(...args),
  updateDeckForUser: vi.fn(),
}));

vi.mock('@/lib/services/card-service', () => ({
  createCardsForUser: (...args: unknown[]) => createCardsForUser(...args),
  updateCardForUser: (...args: unknown[]) => updateCardForUser(...args),
  updateCardsForUser: (...args: unknown[]) => updateCardsForUser(...args),
  moveCardsForUser: (...args: unknown[]) => moveCardsForUser(...args),
  listCardsPageForUser: (...args: unknown[]) => listCardsPageForUser(...args),
  getDeckFrontIndex: (...args: unknown[]) => getDeckFrontIndex(...args),
  getCardDetailForUser: vi.fn(),
  listTagsForUser: async () => [],
}));

vi.mock('@/lib/services/canvas-service', () => ({
  createCanvas: vi.fn(),
  getCanvasSourceForUser: vi.fn(),
  getCanvasUsage: vi.fn(),
  listCanvases: async () => [],
  updateCanvas: vi.fn(),
}));

const submitReview = vi.fn();

vi.mock('@/lib/services/study-service', () => ({
  getStudySession: vi.fn(),
  submitReview: (...args: unknown[]) => submitReview(...args),
}));

const prepareDeletion = vi.fn();
const commitDeletion = vi.fn();

vi.mock('@/lib/services/mcp-draft-service', () => ({
  MAX_CARDS_PER_DELETION: 100,
  prepareDeletion: (...args: unknown[]) => prepareDeletion(...args),
  commitDeletion: (...args: unknown[]) => commitDeletion(...args),
  cancelDeletion: vi.fn(),
  undoDeletion: vi.fn(),
  listRecentDeletions: async () => [],
}));

const EXPECTED_TOOLS = [
  'create_cards', 'create_deck', 'create_mind_map', 'get_card', 'get_deck', 'get_mind_map', 'list_cards',
  'list_decks', 'list_mind_maps', 'list_tags', 'move_cards', 'search_cards', 'update_card', 'update_cards',
  'update_deck', 'update_mind_map',
  'create_canvas', 'get_canvas', 'list_canvases', 'update_canvas',
  'cancel_delete', 'commit_delete', 'list_deletions', 'prepare_delete_canvas', 'prepare_delete_cards',
  'prepare_delete_deck', 'prepare_delete_mind_map', 'undo_delete', 'get_guide',
  'get_study_overview', 'get_due_cards', 'submit_review', 'list_books', 'list_highlights', 'create_cards_from_highlights',
  'list_reminder_programs', 'create_reminder_program', 'set_reminder_active', 'list_exam_skills', 'create_exam_skill',
].sort();

const { handleMcpRequest } = await import('./handle-mcp-request');
const { PROMPT_NAMES } = await import('./prompts');
const { ServiceError } = await import('@/lib/services/service-error');

function rpc(method: string, params: Record<string, unknown> = {}, id = 1): Request {
  return new Request('https://app.test/api/mcp', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2025-06-18',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
  });
}

async function call(method: string, params?: Record<string, unknown>, token: string | null = VALID_TOKEN) {
  const response = await handleMcpRequest(rpc(method, params), token);
  return { status: response.status, body: await response.json() };
}

describe('MCP endpoint', () => {
  beforeEach(() => {
    createMindMap.mockReset();
    getMindMapForUser.mockReset();
    createCardsForUser.mockReset();
    updateCardForUser.mockReset();
    updateCardsForUser.mockReset();
    moveCardsForUser.mockReset();
    listCardsPageForUser.mockReset();
    getDeckFrontIndex.mockReset();
    getDeckFrontIndex.mockResolvedValue(new Map());
    prepareDeletion.mockReset();
    countRecentWrites.mockReset();
    countRecentWrites.mockResolvedValue(0);
    recordActivity.mockReset();
    recordActivity.mockResolvedValue(undefined);
    commitDeletion.mockReset();
    delete process.env.AUTH_URL;
    delete process.env.NEXTAUTH_URL;
  });

  it('answers the standalone SSE GET with 405 so clients stop reconnecting', async () => {
    const get = (token: string | null) =>
      handleMcpRequest(
        new Request('https://app.test/api/mcp', {
          method: 'GET',
          headers: { accept: 'text/event-stream', 'mcp-protocol-version': '2025-06-18' },
        }),
        token,
      );
    const response = await get(VALID_TOKEN);
    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('POST, DELETE, OPTIONS');
    expect(response.headers.get('content-type')).not.toContain('text/event-stream');
    // Without a credential the OAuth challenge still comes first.
    expect((await get(null)).status).toBe(401);
  });

  it('rejects a missing or unknown token with an OAuth challenge', async () => {
    expect((await call('tools/list', {}, null)).status).toBe(401);
    expect((await call('tools/list', {}, `nck_${'b'.repeat(43)}`)).status).toBe(401);
    const response = await handleMcpRequest(rpc('tools/list'), null);
    expect(response.headers.get('www-authenticate')).toBe(
      'Bearer error="invalid_token", error_description="Sign in to NeuroCards to use this connector", scope="mcp:read mcp:write", resource_metadata="https://app.test/.well-known/oauth-protected-resource/api/mcp"',
    );
    expect(response.headers.get('access-control-expose-headers')).toContain('WWW-Authenticate');
  });

  it('completes the initialize handshake with instructions', async () => {
    const { status, body } = await call('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'test', version: '1' },
    });
    expect(status).toBe(200);
    expect(body.result.serverInfo.name).toBe('neurocards');
    expect(body.result.capabilities.tools).toBeDefined();
    expect(body.result.instructions).toContain('create_mind_map');
    expect(body.result.instructions).toContain('create_cards');
  });

  it('lists the mind map and flashcard tools with JSON schemas', async () => {
    const { body } = await call('tools/list');
    const names = body.result.tools.map((tool: { name: string }) => tool.name).sort();
    expect(names).toEqual(EXPECTED_TOOLS);
    const create = body.result.tools.find((tool: { name: string }) => tool.name === 'create_mind_map');
    expect(create.inputSchema.required).toEqual(['markdown']);
  });

  it('creates a map for the token owner and returns its link', async () => {
    createMindMap.mockResolvedValue({
      id: MAP_ID,
      title: 'Cells',
      node_count: 3,
      updated_at: new Date('2026-11-10T00:00:00Z'),
    });
    const { body } = await call('tools/call', {
      name: 'create_mind_map',
      arguments: { markdown: '# Cells\n- Nucleus\n- Membrane' },
    });
    expect(createMindMap).toHaveBeenCalledWith(USER_ID, { title: undefined, markdown: '# Cells\n- Nucleus\n- Membrane' }, 'mcp');
    expect(body.result.isError).toBeFalsy();
    expect(body.result.structuredContent.url).toBe(`https://app.test/mind-maps/${MAP_ID}`);
    expect(body.result.content[0].text).toContain(`https://app.test/mind-maps/${MAP_ID}`);
  });

  it("hides another user's map behind not found", async () => {
    getMindMapForUser.mockRejectedValue(new ServiceError('FORBIDDEN', 'Access denied'));
    const { body } = await call('tools/call', { name: 'get_mind_map', arguments: { id: MAP_ID } });
    expect(body.result.isError).toBe(true);
    expect(body.result.content[0].text).toBe('Mind map not found');
  });

  it('validates tool input', async () => {
    const { body } = await call('tools/call', { name: 'create_mind_map', arguments: { markdown: '' } });
    expect(body.result?.isError ?? Boolean(body.error)).toBe(true);
    expect(createMindMap).not.toHaveBeenCalled();
  });

  it('creates cards in the token owner\'s deck without taking ids from the client', async () => {
    createCardsForUser.mockResolvedValue([{ id: '44444444-4444-4444-8444-444444444444', front: 'What is S?' }]);
    const { body } = await call('tools/call', {
      name: 'create_cards',
      arguments: {
        deck_id: DECK_ID,
        cards: [{ id: 'made-up', user_id: 'someone-else', front: 'What is S?', back: 'Stability', tags: ['fsrs'] }],
      },
    });
    expect(body.result.isError).toBeFalsy();
    expect(createCardsForUser).toHaveBeenCalledWith(USER_ID, DECK_ID, [{ front: 'What is S?', back: 'Stability', tags: ['fsrs'] }]);
    expect(body.result.structuredContent.study_url).toBe(`https://app.test/study/${DECK_ID}`);
  });

  it("hides another user's deck behind not found", async () => {
    createCardsForUser.mockRejectedValue(new ServiceError('FORBIDDEN', 'Access denied'));
    const { body } = await call('tools/call', {
      name: 'create_cards',
      arguments: { deck_id: DECK_ID, cards: [{ front: 'Q', back: 'A' }] },
    });
    expect(body.result.isError).toBe(true);
    expect(body.result.content[0].text).toBe('Deck not found');
  });

  it('updates a card whose id is not RFC 9562', async () => {
    updateCardForUser.mockResolvedValue({ id: LEGACY_CARD_ID, front: 'New front', tags: [] });
    const { body } = await call('tools/call', {
      name: 'update_card',
      arguments: { id: LEGACY_CARD_ID, front: 'New front' },
    });
    expect(body.result.isError).toBeFalsy();
    expect(updateCardForUser).toHaveBeenCalledWith(USER_ID, LEGACY_CARD_ID, { front: 'New front', back: undefined, tags: undefined });
  });

  it('skips cards whose front is already in the deck', async () => {
    getDeckFrontIndex.mockResolvedValue(new Map([['what is s', 'existing-card']]));
    createCardsForUser.mockResolvedValue([{ id: '55555555-5555-4555-8555-555555555555', front: 'What is D?' }]);
    const { body } = await call('tools/call', {
      name: 'create_cards',
      arguments: {
        deck_id: DECK_ID,
        cards: [
          { front: 'What is S?', back: 'Stability' },
          { front: 'what is  D', back: 'Difficulty' },
          { front: 'What is D?', back: 'Duplicate inside the batch' },
        ],
      },
    });
    expect(body.result.isError).toBeFalsy();
    expect(createCardsForUser).toHaveBeenCalledWith(USER_ID, DECK_ID, [{ front: 'what is  D', back: 'Difficulty', tags: [] }]);
    expect(body.result.structuredContent.skipped).toEqual([
      { front: 'What is S?', existing_id: 'existing-card' },
      { front: 'What is D?', existing_id: null },
    ]);
  });

  it('searches cards across decks with paging', async () => {
    listCardsPageForUser.mockResolvedValue({
      total: 3,
      items: [{
        id: LEGACY_CARD_ID, deck_id: DECK_ID, deck_name: 'AWS', front: 'What is EC2?', back: 'Virtual servers',
        tags: ['aws'], state: 'review', due_date: new Date('2026-12-01T00:00:00Z'),
      }],
    });
    const { body } = await call('tools/call', { name: 'search_cards', arguments: { query: 'ec2', limit: 1, include_back: true } });
    expect(listCardsPageForUser).toHaveBeenCalledWith(USER_ID, { query: 'ec2', tag: undefined, state: undefined, limit: 1, offset: 0 });
    expect(body.result.structuredContent.next_offset).toBe(1);
    expect(body.result.structuredContent.cards[0]).toMatchObject({ deck_name: 'AWS', back: 'Virtual servers' });
  });

  it('moves cards and hides foreign cards behind not found', async () => {
    moveCardsForUser.mockRejectedValueOnce(new ServiceError('FORBIDDEN', 'Access denied'));
    const refused = await call('tools/call', { name: 'move_cards', arguments: { card_ids: [LEGACY_CARD_ID], deck_id: DECK_ID } });
    expect(refused.body.result.content[0].text).toBe('Card not found');

    moveCardsForUser.mockResolvedValueOnce({ moved: 1, already_there: 0 });
    const moved = await call('tools/call', { name: 'move_cards', arguments: { card_ids: [LEGACY_CARD_ID], deck_id: DECK_ID } });
    expect(moved.body.result.structuredContent).toMatchObject({ moved: 1, deck_url: `https://app.test/decks/${DECK_ID}` });
  });

  it('refuses an empty update', async () => {
    const { body } = await call('tools/call', { name: 'update_deck', arguments: { deck_id: DECK_ID } });
    expect(body.result.isError).toBe(true);
    expect(body.result.content[0].text).toBe('Send a new name, description or subject.');
  });

  it('prepares a deletion without deleting and passes the actor', async () => {
    prepareDeletion.mockResolvedValue({
      status: 'ready', draft_id: MAP_ID, kind: 'delete_deck',
      preview: { summary: 'Delete the deck "AWS" (2 cards)', effects: ['Deletes 2 cards.'], undo_available: true },
      expected_name: 'AWS', expected_count: 2, expires_at: '2026-12-05T00:15:00.000Z',
    });
    const { body } = await call('tools/call', { name: 'prepare_delete_deck', arguments: { deck_id: DECK_ID } });
    expect(prepareDeletion).toHaveBeenCalledWith(
      expect.objectContaining({ userId: USER_ID, credentialId: 'token:token-1' }), 'delete_deck', [DECK_ID],
    );
    expect(body.result.isError).toBeFalsy();
    expect(body.result.content[0].text).toContain('Nothing is deleted yet');
    expect(body.result.structuredContent.expected_count).toBe(2);
  });

  it('returns business outcomes of commit_delete as non-errors', async () => {
    commitDeletion.mockResolvedValue({ status: 'confirmation_required', draft_id: MAP_ID, preview: { summary: 'Delete X', effects: [], undo_available: true } });
    const { body } = await call('tools/call', {
      name: 'commit_delete',
      arguments: { draft_id: MAP_ID, expected_name: 'AWS', expected_count: 2, user_confirmed: false },
    });
    expect(commitDeletion).toHaveBeenCalledWith(expect.objectContaining({ userId: USER_ID }), MAP_ID, { name: 'AWS', count: 2 }, false);
    expect(body.result.isError).toBeFalsy();
    expect(body.result.structuredContent.status).toBe('confirmation_required');
  });

  it('serves the guides through get_guide', async () => {
    const { body } = await call('tools/call', { name: 'get_guide', arguments: { topic: 'canvas' } });
    expect(body.result.isError).toBeFalsy();
    expect(body.result.content[0].text).toContain('self-contained HTML');
  });

  it('lists the prompts and fills in their arguments', async () => {
    const listed = await call('prompts/list');
    expect(listed.body.result.prompts.map((prompt: { name: string }) => prompt.name).sort()).toEqual([...PROMPT_NAMES].sort());
    const { body } = await call('prompts/get', { name: 'make_flashcards', arguments: { topic: 'EC2', deck: 'AWS' } });
    const text = body.result.messages[0].content.text;
    expect(text).toContain('about: EC2');
    expect(text).toContain('"AWS"');
  });

  it('lists guide resources and the user\'s decks', async () => {
    const { body } = await call('resources/list');
    const uris = body.result.resources.map((resource: { uri: string }) => resource.uri);
    expect(uris).toContain('neurocards://guides/cards');
    expect(uris).toContain('neurocards://templates/canvas.html');
    expect(uris).toContain(`neurocards://decks/${DECK_ID}`);
    const templates = await call('resources/templates/list');
    expect(templates.body.result.resourceTemplates.map((t: { uriTemplate: string }) => t.uriTemplate)).toContain('neurocards://canvases/{id}');
  });

  it("hides another user's deck resource behind not found", async () => {
    getDeckDetailForUser.mockRejectedValueOnce(new ServiceError('FORBIDDEN', 'Access denied'));
    const { body } = await call('resources/read', { uri: `neurocards://decks/${DECK_ID}` });
    expect(body.error.message).toContain('Deck not found');
    expect(body.error.message).not.toContain('Access denied');
  });

  it('refuses writes on a read-only connection but allows reads', async () => {
    const write = await handleMcpRequest(rpc('tools/call', { name: 'update_deck', arguments: { deck_id: DECK_ID, name: 'X' } }), READ_ONLY_TOKEN);
    const writeBody = await write.json();
    expect(writeBody.result.isError).toBe(true);
    expect(writeBody.result.content[0].text).toContain('read-only');

    const read = await handleMcpRequest(rpc('tools/call', { name: 'get_guide', arguments: { topic: 'fsrs' } }), READ_ONLY_TOKEN);
    expect((await read.json()).result.isError).toBeFalsy();
  });

  it('rate-limits writes per credential and logs every call redacted', async () => {
    countRecentWrites.mockResolvedValue(60);
    const { body } = await call('tools/call', { name: 'update_deck', arguments: { deck_id: DECK_ID, name: 'X' } });
    expect(body.result.isError).toBe(true);
    expect(body.result.content[0].text).toContain('Too many changes');
    expect(countRecentWrites).toHaveBeenCalledWith('token:token-1');
    await vi.waitFor(() => expect(recordActivity).toHaveBeenCalled());
    expect(recordActivity.mock.calls[0][0]).toMatchObject({ tool: 'update_deck', status: 'rate_limited', isWrite: true, userId: USER_ID });
  });

  it('records a review through the FSRS service with a generated idempotency key', async () => {
    submitReview.mockResolvedValue({ scheduled_days: 3, due_date: new Date('2026-12-08T00:00:00Z'), schedule: { state: 'review' } });
    const { body } = await call('tools/call', { name: 'submit_review', arguments: { card_id: LEGACY_CARD_ID, rating: 'good' } });
    expect(body.result.isError).toBeFalsy();
    expect(submitReview).toHaveBeenCalledWith(USER_ID, LEGACY_CARD_ID, 'good', expect.stringMatching(/^[0-9a-f-]{36}$/));
    expect(body.result.content[0].text).toContain('Next review in 3 days');
  });
});
