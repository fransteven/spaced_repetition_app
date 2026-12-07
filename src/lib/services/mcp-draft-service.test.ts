import { beforeEach, describe, expect, it, vi } from 'vitest';

// A tiny chainable stand-in for Drizzle: every builder call returns the chain, awaiting it yields `rows`.
function chain(rows: unknown[]): Record<string, unknown> {
  const target: Record<string, unknown> = {};
  const proxy: Record<string, unknown> = new Proxy(target, {
    get(_, key) {
      if (key === 'then') return (resolve: (value: unknown) => void) => resolve(rows);
      if (key === 'catch') return () => proxy;
      return () => proxy;
    },
  });
  return proxy;
}

const state = { selectRows: [] as unknown[], claimRows: [] as unknown[], updates: 0 };

vi.mock('@/lib/db', () => ({
  db: {
    select: () => chain(state.selectRows),
    update: () => {
      state.updates += 1;
      return chain([]);
    },
    transaction: async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({ update: () => chain(state.claimRows), select: () => chain([]) }),
  },
}));

const {
  commitDeletion,
  fingerprintOf,
  normalizeName,
  verifyExpectations,
} = await import('./mcp-draft-service');

const ACTOR = { userId: 'user-1', credentialId: 'token:1', clientName: 'Claude' };
const PREVIEW = { summary: 'Delete the deck "Biología" (3 cards)', effects: [], undo_available: true };

function draft(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'draft-1',
    user_id: 'user-1',
    kind: 'delete_deck',
    status: 'ready',
    target_ids: ['deck-1'],
    preview: PREVIEW,
    expected_name: 'Biología',
    expected_count: 3,
    fingerprint: 'abc',
    receipt: null,
    expires_at: new Date(Date.now() + 60_000),
    ...overrides,
  };
}

describe('deletion draft helpers', () => {
  it('compares names without case, accents or extra spaces', () => {
    expect(normalizeName('  Biología   Celular ')).toBe(normalizeName('biologia celular'));
    expect(normalizeName('Biología')).not.toBe(normalizeName('Biologías'));
  });

  it('fingerprints do not depend on key order', () => {
    expect(fingerprintOf({ a: 1, b: { c: 2, d: [1, 2] } })).toBe(fingerprintOf({ b: { d: [1, 2], c: 2 }, a: 1 }));
    expect(fingerprintOf({ a: 1 })).not.toBe(fingerprintOf({ a: 2 }));
  });

  it('requires the exact count and a matching name', () => {
    const target = { expected_name: 'Biología', expected_count: 3 };
    expect(verifyExpectations(target, { name: 'biologia', count: 3 })).toEqual([]);
    expect(verifyExpectations(target, { name: 'Química', count: 2 }).map((diff) => diff.field)).toEqual([
      'expected_name',
      'expected_count',
    ]);
  });
});

describe('commitDeletion', () => {
  beforeEach(() => {
    state.selectRows = [];
    state.claimRows = [];
    state.updates = 0;
  });

  it('reports a mismatch before anything else', async () => {
    state.selectRows = [draft()];
    const outcome = await commitDeletion(ACTOR, 'draft-1', { name: 'Química', count: 3 }, true);
    expect(outcome.status).toBe('mismatch');
  });

  it('asks for the user confirmation', async () => {
    state.selectRows = [draft()];
    const outcome = await commitDeletion(ACTOR, 'draft-1', { name: 'biologia', count: 3 }, false);
    expect(outcome).toMatchObject({ status: 'confirmation_required', preview: PREVIEW });
  });

  it('is idempotent once committed', async () => {
    const receipt = { deleted: { decks: 1, cards: 3, review_logs: 0, canvases: 0, mind_maps: 0 }, undo_until: null };
    state.selectRows = [draft({ status: 'committed', receipt })];
    const outcome = await commitDeletion(ACTOR, 'draft-1', { name: 'Biología', count: 3 }, true);
    expect(outcome).toEqual({ status: 'already_deleted', draft_id: 'draft-1', receipt });
  });

  it('expires an old draft', async () => {
    state.selectRows = [draft({ expires_at: new Date(Date.now() - 1000) })];
    const outcome = await commitDeletion(ACTOR, 'draft-1', { name: 'Biología', count: 3 }, true);
    expect(outcome.status).toBe('expired');
    expect(state.updates).toBe(1);
  });

  it('stops when another call already claimed the draft', async () => {
    state.selectRows = [draft()];
    state.claimRows = [];
    const outcome = await commitDeletion(ACTOR, 'draft-1', { name: 'Biología', count: 3 }, true);
    expect(outcome).toMatchObject({ status: 'not_ready', current_status: 'committing' });
  });

  it('hides a missing or foreign draft behind not found', async () => {
    state.selectRows = [];
    await expect(commitDeletion(ACTOR, 'draft-x', { name: 'a', count: 1 }, true)).rejects.toThrow('Deletion draft not found');
  });
});
