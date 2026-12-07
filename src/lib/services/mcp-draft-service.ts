import { createHash } from 'node:crypto';
import { and, count, desc, eq, getTableColumns, gt, inArray, isNull, lt, max, sql } from 'drizzle-orm';
import type { InferSelectModel } from 'drizzle-orm';

import { db } from '@/lib/db';
import {
  bookAnnotations,
  books,
  canvases,
  cardSchedules,
  cardSources,
  cards,
  decks,
  mcpDrafts,
  mindMaps,
  reminderPrograms,
  reminderSchedules,
  reviewLogs,
  type McpDraftKind,
} from '@/lib/db/schema';
import { assertCardsOwnership } from '@/lib/services/card-service';
import { assertDeckOwnership } from '@/lib/services/deck-service';
import { getCanvasForUser } from '@/lib/services/canvas-service';
import { getMindMapForUser } from '@/lib/services/mind-map-service';
import { ServiceError } from '@/lib/services/service-error';
import {
  emptyBackup,
  reviveCanvas,
  reviveCard,
  reviveCardSource,
  reviveDeck,
  reviveMindMap,
  reviveProgram,
  reviveProgramSchedule,
  reviveReviewLog,
  reviveSchedule,
  toJson,
  type DeletionBackup,
  type DeletionPreview,
  type DeletionReceipt,
} from '@/lib/services/deletion-backup';

/**
 * Two-step deletions for AI assistants (MCP), after novatech's prepare → commit drafts:
 * 1. prepareDeletion checks ownership, describes the effects and stores a "ready" draft with the
 *    name and count the assistant must echo back, plus a fingerprint of the target's state.
 * 2. commitDeletion verifies the echoed values and the user's confirmation, claims the draft
 *    atomically (no double execution), re-checks the fingerprint (stale if the target changed),
 *    keeps a backup and deletes, all in one transaction.
 * 3. undoDeletion restores the backup with the original ids within 7 days.
 */

export interface DraftActor {
  userId: string;
  credentialId: string;
  clientName: string;
}

export type McpDraft = InferSelectModel<typeof mcpDrafts>;
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Reader = typeof db | Tx;

export const DRAFT_TTL_MS = 15 * 60 * 1000;
export const UNDO_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
export const MAX_BACKUP_BYTES = 5 * 1024 * 1024;
export const MAX_CARDS_PER_DELETION = 100;
const DRAFT_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const INSERT_CHUNK = 500;

const DRAFT_NOT_FOUND = 'Deletion draft not found';

interface TargetSnapshot {
  summary: string;
  name: string;
  count: number;
  effects: string[];
  estimatedBytes: number;
  state: unknown;
}

/** Case, accents and spacing don't matter; anything else does. */
export function normalizeName(value: string): string {
  return value.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value instanceof Date) return value.toISOString();
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, inner]) => [key, sortKeys(inner)]),
    );
  }
  return value;
}

/** sha256 of the target's state as JSON with sorted keys: key order never changes the result. */
export function fingerprintOf(state: unknown): string {
  return createHash('sha256').update(JSON.stringify(sortKeys(state))).digest('hex').slice(0, 32);
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

function toIso(value: Date | string | null): string | null {
  if (value === null) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

// ── Snapshots: what is about to be deleted, read the same way at prepare and at commit ─────────

async function snapshotCards(reader: Reader, userId: string, ids: readonly string[]): Promise<TargetSnapshot | null> {
  const rows = await reader
    .select({ id: cards.id, deck_id: cards.deck_id, updated_at: cards.updated_at, deck_name: decks.name })
    .from(cards)
    .innerJoin(decks, eq(decks.id, cards.deck_id))
    .where(and(inArray(cards.id, [...ids]), eq(decks.user_id, userId)));
  if (rows.length !== new Set(ids).size) return null;

  const [reviews] = await reader.select({ total: count() }).from(reviewLogs).where(inArray(reviewLogs.card_id, [...ids]));
  const deckNames = [...new Set(rows.map((row) => row.deck_name))].sort((a, b) => a.localeCompare(b));
  const name = deckNames.join(', ');
  const reviewCount = reviews?.total ?? 0;
  return {
    summary: `Delete ${plural(rows.length, 'card')} from ${name}`,
    name,
    count: rows.length,
    effects: [
      `Deletes ${plural(rows.length, 'card')} from ${deckNames.length === 1 ? 'the deck' : 'the decks'} "${name}".`,
      `Their study progress and ${plural(reviewCount, 'review')} are deleted with them.`,
    ],
    estimatedBytes: rows.length * 1200 + reviewCount * 250,
    state: rows.map((row) => ({ id: row.id, deck: row.deck_id, updated: row.updated_at })).sort((a, b) => a.id.localeCompare(b.id)),
  };
}

async function snapshotDeck(reader: Reader, userId: string, deckId: string): Promise<TargetSnapshot | null> {
  const [deck] = await reader
    .select({ id: decks.id, name: decks.name })
    .from(decks)
    .where(and(eq(decks.id, deckId), eq(decks.user_id, userId)));
  if (!deck) return null;

  const [[cardStats], [reviews], [programs], [linked]] = await Promise.all([
    reader.select({ total: count(), latest: max(cards.updated_at) }).from(cards).where(eq(cards.deck_id, deckId)),
    reader
      .select({ total: count() })
      .from(reviewLogs)
      .innerJoin(cards, eq(cards.id, reviewLogs.card_id))
      .where(eq(cards.deck_id, deckId)),
    reader.select({ total: count() }).from(reminderPrograms).where(eq(reminderPrograms.deck_id, deckId)),
    reader.select({ total: count() }).from(canvases).where(and(eq(canvases.deck_id, deckId), eq(canvases.user_id, userId))),
  ]);
  const cardCount = cardStats?.total ?? 0;
  const reviewCount = reviews?.total ?? 0;
  const programCount = programs?.total ?? 0;
  const canvasCount = linked?.total ?? 0;

  const effects = [
    `Deletes the deck "${deck.name}" and its ${plural(cardCount, 'card')}.`,
    `All study progress and ${plural(reviewCount, 'review')} in it are deleted.`,
  ];
  if (programCount > 0) effects.push(`${plural(programCount, 'reminder program')} for this deck ${programCount === 1 ? 'is' : 'are'} deleted.`);
  if (canvasCount > 0) effects.push(`${plural(canvasCount, 'canvas')} linked to it stay, no longer linked to a deck.`);

  return {
    summary: `Delete the deck "${deck.name}" (${plural(cardCount, 'card')})`,
    name: deck.name,
    count: cardCount,
    effects,
    estimatedBytes: 500 + cardCount * 1200 + reviewCount * 250,
    state: { id: deck.id, name: deck.name, cards: cardCount, latest: toIso(cardStats?.latest ?? null) },
  };
}

async function snapshotCanvas(reader: Reader, userId: string, canvasId: string): Promise<TargetSnapshot | null> {
  const [canvas] = await reader
    .select({ id: canvases.id, title: canvases.title, size_bytes: canvases.size_bytes, updated_at: canvases.updated_at })
    .from(canvases)
    .where(and(eq(canvases.id, canvasId), eq(canvases.user_id, userId)));
  if (!canvas) return null;
  const kb = Math.ceil(canvas.size_bytes / 1024);
  return {
    summary: `Delete the canvas "${canvas.title}"`,
    name: canvas.title,
    count: 1,
    effects: [`Deletes the canvas "${canvas.title}" (${kb} KB).`],
    estimatedBytes: canvas.size_bytes + 1000,
    state: { id: canvas.id, title: canvas.title, size: canvas.size_bytes, updated: canvas.updated_at },
  };
}

async function snapshotMindMap(reader: Reader, userId: string, mapId: string): Promise<TargetSnapshot | null> {
  const [map] = await reader
    .select({ id: mindMaps.id, title: mindMaps.title, node_count: mindMaps.node_count, updated_at: mindMaps.updated_at, size: sql<number>`length(${mindMaps.markdown})` })
    .from(mindMaps)
    .where(and(eq(mindMaps.id, mapId), eq(mindMaps.user_id, userId)));
  if (!map) return null;
  return {
    summary: `Delete the mind map "${map.title}"`,
    name: map.title,
    count: 1,
    effects: [`Deletes the mind map "${map.title}" (${plural(map.node_count, 'node')}).`],
    estimatedBytes: Number(map.size) * 4 + 1000,
    state: { id: map.id, title: map.title, updated: map.updated_at },
  };
}

function snapshotTarget(reader: Reader, userId: string, kind: McpDraftKind, ids: readonly string[]): Promise<TargetSnapshot | null> {
  switch (kind) {
    case 'delete_cards':
      return snapshotCards(reader, userId, ids);
    case 'delete_deck':
      return snapshotDeck(reader, userId, ids[0]);
    case 'delete_canvas':
      return snapshotCanvas(reader, userId, ids[0]);
    case 'delete_mind_map':
      return snapshotMindMap(reader, userId, ids[0]);
  }
}

/** Ownership checks with the same errors as the rest of the app (foreign ids read as not found). */
async function assertTargetOwnership(userId: string, kind: McpDraftKind, ids: readonly string[]): Promise<void> {
  switch (kind) {
    case 'delete_cards':
      if (ids.length === 0 || ids.length > MAX_CARDS_PER_DELETION) {
        throw new ServiceError('VALIDATION_ERROR', `Delete between 1 and ${MAX_CARDS_PER_DELETION} cards at a time`);
      }
      return assertCardsOwnership(userId, ids);
    case 'delete_deck':
      return assertDeckOwnership(userId, ids[0]);
    case 'delete_canvas':
      await getCanvasForUser(userId, ids[0]);
      return;
    case 'delete_mind_map':
      await getMindMapForUser(userId, ids[0]);
      return;
  }
}

// ── Prepare ─────────────────────────────────────────────────────────────────────────────────────

export interface PreparedDeletion {
  status: 'ready';
  draft_id: string;
  kind: McpDraftKind;
  preview: DeletionPreview;
  expected_name: string;
  expected_count: number;
  expires_at: string;
}

export async function prepareDeletion(actor: DraftActor, kind: McpDraftKind, targetIds: readonly string[]): Promise<PreparedDeletion> {
  const ids = [...new Set(targetIds)];
  await assertTargetOwnership(actor.userId, kind, ids);
  const snapshot = await snapshotTarget(db, actor.userId, kind, ids);
  if (!snapshot) throw new ServiceError('NOT_FOUND', 'Nothing to delete');

  const undoAvailable = snapshot.estimatedBytes <= MAX_BACKUP_BYTES;
  const preview: DeletionPreview = {
    summary: snapshot.summary,
    effects: [
      ...snapshot.effects,
      undoAvailable
        ? 'It can be undone for 7 days with undo_delete.'
        : 'This is too much data to keep a backup: it CANNOT be undone.',
    ],
    undo_available: undoAvailable,
  };

  const expiresAt = new Date(Date.now() + DRAFT_TTL_MS);
  const [draft] = await db
    .insert(mcpDrafts)
    .values({
      user_id: actor.userId,
      credential_id: actor.credentialId,
      client_name: actor.clientName,
      kind,
      status: 'ready',
      target_ids: ids,
      preview,
      expected_name: snapshot.name,
      expected_count: snapshot.count,
      fingerprint: fingerprintOf(snapshot.state),
      expires_at: expiresAt,
    })
    .returning({ id: mcpDrafts.id });

  return {
    status: 'ready',
    draft_id: draft.id,
    kind,
    preview,
    expected_name: snapshot.name,
    expected_count: snapshot.count,
    expires_at: expiresAt.toISOString(),
  };
}

// ── Commit ──────────────────────────────────────────────────────────────────────────────────────

export interface ExpectedValues {
  name: string;
  count: number;
}

export interface ExpectationDiff {
  field: 'expected_name' | 'expected_count';
  draft_value: string | number;
  provided_value: string | number;
}

/** The assistant must echo the exact name and count it showed the user. */
export function verifyExpectations(draft: Pick<McpDraft, 'expected_name' | 'expected_count'>, provided: ExpectedValues): ExpectationDiff[] {
  const diffs: ExpectationDiff[] = [];
  if (normalizeName(provided.name) !== normalizeName(draft.expected_name)) {
    diffs.push({ field: 'expected_name', draft_value: draft.expected_name, provided_value: provided.name });
  }
  if (provided.count !== draft.expected_count) {
    diffs.push({ field: 'expected_count', draft_value: draft.expected_count, provided_value: provided.count });
  }
  return diffs;
}

export type CommitOutcome =
  | { status: 'deleted'; draft_id: string; receipt: DeletionReceipt }
  | { status: 'already_deleted'; draft_id: string; receipt: DeletionReceipt | null }
  | { status: 'mismatch'; draft_id: string; diffs: ExpectationDiff[] }
  | { status: 'confirmation_required'; draft_id: string; preview: DeletionPreview }
  | { status: 'expired'; draft_id: string }
  | { status: 'stale'; draft_id: string }
  | { status: 'not_ready'; draft_id: string; current_status: string };

async function loadDraft(userId: string, draftId: string): Promise<McpDraft> {
  const [draft] = await db.select().from(mcpDrafts).where(and(eq(mcpDrafts.id, draftId), eq(mcpDrafts.user_id, userId)));
  if (!draft) throw new ServiceError('NOT_FOUND', DRAFT_NOT_FOUND);
  return draft;
}

async function collectBackup(tx: Tx, userId: string, kind: McpDraftKind, ids: readonly string[]): Promise<DeletionBackup> {
  const backup = emptyBackup();
  if (kind === 'delete_canvas') {
    backup.canvases = toJson(await tx.select().from(canvases).where(and(eq(canvases.id, ids[0]), eq(canvases.user_id, userId))));
    return backup;
  }
  if (kind === 'delete_mind_map') {
    backup.mind_maps = toJson(await tx.select().from(mindMaps).where(and(eq(mindMaps.id, ids[0]), eq(mindMaps.user_id, userId))));
    return backup;
  }

  // Cards of a deck are found by deck id (a deck can be large); loose cards by their ids.
  const cardFilter = kind === 'delete_deck' ? eq(cards.deck_id, ids[0]) : inArray(cards.id, [...ids]);
  const [cardRows, scheduleRows, logRows, sourceRows] = await Promise.all([
    tx.select().from(cards).where(cardFilter),
    tx.select(getTableColumns(cardSchedules)).from(cardSchedules).innerJoin(cards, eq(cards.id, cardSchedules.card_id)).where(cardFilter),
    tx.select(getTableColumns(reviewLogs)).from(reviewLogs).innerJoin(cards, eq(cards.id, reviewLogs.card_id)).where(cardFilter),
    tx.select(getTableColumns(cardSources)).from(cardSources).innerJoin(cards, eq(cards.id, cardSources.card_id)).where(cardFilter),
  ]);
  backup.cards = toJson(cardRows);
  backup.card_schedules = toJson(scheduleRows);
  backup.review_logs = toJson(logRows);
  backup.card_sources = toJson(sourceRows);

  if (kind === 'delete_deck') {
    const [deckRows, programRows, linked] = await Promise.all([
      tx.select().from(decks).where(and(eq(decks.id, ids[0]), eq(decks.user_id, userId))),
      tx.select().from(reminderPrograms).where(eq(reminderPrograms.deck_id, ids[0])),
      tx.select({ id: canvases.id }).from(canvases).where(and(eq(canvases.deck_id, ids[0]), eq(canvases.user_id, userId))),
    ]);
    const programIds = programRows.map((program) => program.id);
    const programSchedules = programIds.length > 0
      ? await tx.select().from(reminderSchedules).where(inArray(reminderSchedules.program_id, programIds))
      : [];
    backup.decks = toJson(deckRows);
    backup.reminder_programs = toJson(programRows);
    backup.reminder_schedules = toJson(programSchedules);
    backup.relink_canvas_ids = linked.map((canvas) => canvas.id);
  }
  return backup;
}

async function executeDeletion(tx: Tx, userId: string, kind: McpDraftKind, ids: readonly string[]): Promise<void> {
  switch (kind) {
    case 'delete_cards':
      // Ownership was re-checked through the snapshot inside this transaction.
      await tx.delete(cards).where(inArray(cards.id, [...ids]));
      return;
    case 'delete_deck':
      await tx.delete(decks).where(and(eq(decks.id, ids[0]), eq(decks.user_id, userId)));
      return;
    case 'delete_canvas':
      await tx.delete(canvases).where(and(eq(canvases.id, ids[0]), eq(canvases.user_id, userId)));
      return;
    case 'delete_mind_map':
      await tx.delete(mindMaps).where(and(eq(mindMaps.id, ids[0]), eq(mindMaps.user_id, userId)));
      return;
  }
}

export async function commitDeletion(
  actor: DraftActor,
  draftId: string,
  expected: ExpectedValues,
  userConfirmed: boolean,
): Promise<CommitOutcome> {
  const draft = await loadDraft(actor.userId, draftId);
  if (draft.status === 'committed' || draft.status === 'undone') {
    return { status: 'already_deleted', draft_id: draft.id, receipt: draft.receipt };
  }
  if (draft.status !== 'ready') return { status: 'not_ready', draft_id: draft.id, current_status: draft.status };
  if (draft.expires_at.getTime() <= Date.now()) {
    await db.update(mcpDrafts).set({ status: 'expired', updated_at: new Date() }).where(and(eq(mcpDrafts.id, draft.id), eq(mcpDrafts.status, 'ready')));
    return { status: 'expired', draft_id: draft.id };
  }

  const diffs = verifyExpectations(draft, expected);
  if (diffs.length > 0) return { status: 'mismatch', draft_id: draft.id, diffs };
  if (!userConfirmed) return { status: 'confirmation_required', draft_id: draft.id, preview: draft.preview };

  try {
    return await db.transaction(async (tx): Promise<CommitOutcome> => {
      const now = new Date();
      // Atomic claim: a second commit of the same draft finds no "ready" row and stops here.
      const [claimed] = await tx
        .update(mcpDrafts)
        .set({ status: 'committing', updated_at: now })
        .where(and(
          eq(mcpDrafts.id, draft.id),
          eq(mcpDrafts.user_id, actor.userId),
          eq(mcpDrafts.status, 'ready'),
          gt(mcpDrafts.expires_at, now),
        ))
        .returning();
      if (!claimed) return { status: 'not_ready', draft_id: draft.id, current_status: 'committing' };

      const snapshot = await snapshotTarget(tx, actor.userId, claimed.kind, claimed.target_ids);
      if (!snapshot || fingerprintOf(snapshot.state) !== claimed.fingerprint) {
        await tx.update(mcpDrafts).set({ status: 'stale', updated_at: now }).where(eq(mcpDrafts.id, claimed.id));
        return { status: 'stale', draft_id: claimed.id };
      }

      const backup = await collectBackup(tx, actor.userId, claimed.kind, claimed.target_ids);
      const backupBytes = Buffer.byteLength(JSON.stringify(backup));
      const keepBackup = backupBytes <= MAX_BACKUP_BYTES;
      await executeDeletion(tx, actor.userId, claimed.kind, claimed.target_ids);

      const undoUntil = keepBackup ? new Date(now.getTime() + UNDO_WINDOW_MS) : null;
      const receipt: DeletionReceipt = {
        deleted: {
          decks: backup.decks.length,
          cards: backup.cards.length,
          review_logs: backup.review_logs.length,
          canvases: backup.canvases.length,
          mind_maps: backup.mind_maps.length,
        },
        undo_until: undoUntil?.toISOString() ?? null,
      };
      await tx
        .update(mcpDrafts)
        .set({
          status: 'committed',
          backup: keepBackup ? backup : null,
          backup_bytes: backupBytes,
          receipt,
          committed_at: now,
          undo_until: undoUntil,
          updated_at: now,
        })
        .where(eq(mcpDrafts.id, claimed.id));
      return { status: 'deleted', draft_id: claimed.id, receipt };
    });
  } catch (error) {
    await db
      .update(mcpDrafts)
      .set({ status: 'failed', error: error instanceof Error ? error.message.slice(0, 500) : 'Unknown error', updated_at: new Date() })
      .where(and(eq(mcpDrafts.id, draft.id), eq(mcpDrafts.status, 'ready')))
      .catch(() => undefined);
    throw error;
  }
}

// ── Cancel, undo, history ───────────────────────────────────────────────────────────────────────

export async function cancelDeletion(actor: DraftActor, draftId: string): Promise<{ status: 'cancelled' | 'not_cancellable'; current_status: string }> {
  const draft = await loadDraft(actor.userId, draftId);
  if (draft.status !== 'ready' && draft.status !== 'stale') {
    return { status: 'not_cancellable', current_status: draft.status };
  }
  await db
    .update(mcpDrafts)
    .set({ status: 'cancelled', updated_at: new Date() })
    .where(and(eq(mcpDrafts.id, draft.id), eq(mcpDrafts.user_id, actor.userId)));
  return { status: 'cancelled', current_status: 'cancelled' };
}

function chunked<T>(rows: readonly T[]): T[][] {
  const parts: T[][] = [];
  for (let index = 0; index < rows.length; index += INSERT_CHUNK) parts.push(rows.slice(index, index + INSERT_CHUNK));
  return parts;
}

async function restoreBackup(tx: Tx, userId: string, backup: DeletionBackup): Promise<void> {
  // Loose cards go back into their decks, which must still exist and belong to the user.
  const deckIds = new Set(backup.decks.map((deck) => deck.id));
  const parentDeckIds = [...new Set(backup.cards.map((card) => card.deck_id))].filter((id) => !deckIds.has(id));
  if (parentDeckIds.length > 0) {
    const existing = await tx.select({ id: decks.id }).from(decks).where(and(inArray(decks.id, parentDeckIds), eq(decks.user_id, userId)));
    if (existing.length !== parentDeckIds.length) {
      throw new ServiceError('UNAVAILABLE', 'The deck these cards came from no longer exists, so they cannot be restored.');
    }
  }

  for (const part of chunked(backup.decks.map(reviveDeck))) await tx.insert(decks).values(part);
  for (const part of chunked(backup.cards.map(reviveCard))) await tx.insert(cards).values(part);
  for (const part of chunked(backup.card_schedules.map(reviveSchedule))) await tx.insert(cardSchedules).values(part);
  for (const part of chunked(backup.review_logs.map(reviveReviewLog))) await tx.insert(reviewLogs).values(part);

  // A source points at a book and maybe a highlight that may have been deleted since.
  const sources = backup.card_sources.map(reviveCardSource);
  if (sources.length > 0) {
    const bookIds = [...new Set(sources.map((source) => source.book_id))];
    const annotationIds = [...new Set(sources.flatMap((source) => (source.annotation_id ? [source.annotation_id] : [])))];
    const [liveBooks, liveAnnotations] = await Promise.all([
      tx.select({ id: books.id }).from(books).where(and(inArray(books.id, bookIds), eq(books.user_id, userId))),
      annotationIds.length > 0
        ? tx.select({ id: bookAnnotations.id }).from(bookAnnotations).where(inArray(bookAnnotations.id, annotationIds))
        : Promise.resolve([]),
    ]);
    const bookSet = new Set(liveBooks.map((book) => book.id));
    const annotationSet = new Set(liveAnnotations.map((annotation) => annotation.id));
    const restorable = sources
      .filter((source) => bookSet.has(source.book_id))
      .map((source) => ({ ...source, annotation_id: source.annotation_id && annotationSet.has(source.annotation_id) ? source.annotation_id : null }));
    for (const part of chunked(restorable)) await tx.insert(cardSources).values(part);
  }

  for (const part of chunked(backup.reminder_programs.map(reviveProgram))) await tx.insert(reminderPrograms).values(part);
  for (const part of chunked(backup.reminder_schedules.map(reviveProgramSchedule))) await tx.insert(reminderSchedules).values(part);
  if (backup.relink_canvas_ids.length > 0 && backup.decks.length > 0) {
    await tx
      .update(canvases)
      .set({ deck_id: backup.decks[0].id })
      .where(and(inArray(canvases.id, backup.relink_canvas_ids), eq(canvases.user_id, userId), isNull(canvases.deck_id)));
  }
  for (const part of chunked(backup.canvases.map(reviveCanvas))) await tx.insert(canvases).values(part);
  for (const part of chunked(backup.mind_maps.map(reviveMindMap))) await tx.insert(mindMaps).values(part);
}

export type UndoOutcome =
  | { status: 'restored'; draft_id: string; restored: DeletionReceipt['deleted'] }
  | { status: 'already_restored'; draft_id: string };

export async function undoDeletion(actor: DraftActor, draftId: string): Promise<UndoOutcome> {
  const draft = await loadDraft(actor.userId, draftId);
  if (draft.status === 'undone') return { status: 'already_restored', draft_id: draft.id };
  if (draft.status !== 'committed') {
    throw new ServiceError('VALIDATION_ERROR', `Only a completed deletion can be undone (this one is ${draft.status}).`);
  }
  if (!draft.backup || !draft.undo_until || draft.undo_until.getTime() <= Date.now()) {
    throw new ServiceError('UNAVAILABLE', 'This deletion can no longer be undone.');
  }

  const backup = draft.backup;
  return db.transaction(async (tx): Promise<UndoOutcome> => {
    const now = new Date();
    const [claimed] = await tx
      .update(mcpDrafts)
      .set({ status: 'undone', undone_at: now, backup: null, updated_at: now })
      .where(and(eq(mcpDrafts.id, draft.id), eq(mcpDrafts.user_id, actor.userId), eq(mcpDrafts.status, 'committed')))
      .returning({ id: mcpDrafts.id });
    if (!claimed) return { status: 'already_restored', draft_id: draft.id };

    await restoreBackup(tx, actor.userId, backup);
    return {
      status: 'restored',
      draft_id: draft.id,
      restored: {
        decks: backup.decks.length,
        cards: backup.cards.length,
        review_logs: backup.review_logs.length,
        canvases: backup.canvases.length,
        mind_maps: backup.mind_maps.length,
      },
    };
  });
}

export interface DeletionHistoryItem {
  draft_id: string;
  kind: McpDraftKind;
  summary: string;
  status: string;
  client_name: string;
  committed_at: string | null;
  undo_until: string | null;
  can_undo: boolean;
}

export async function listRecentDeletions(userId: string, limit = 20): Promise<DeletionHistoryItem[]> {
  const rows = await db
    .select({
      id: mcpDrafts.id,
      kind: mcpDrafts.kind,
      preview: mcpDrafts.preview,
      status: mcpDrafts.status,
      client_name: mcpDrafts.client_name,
      committed_at: mcpDrafts.committed_at,
      undo_until: mcpDrafts.undo_until,
      has_backup: sql<boolean>`${mcpDrafts.backup} is not null`,
    })
    .from(mcpDrafts)
    .where(and(eq(mcpDrafts.user_id, userId), inArray(mcpDrafts.status, ['committed', 'undone'])))
    .orderBy(desc(mcpDrafts.committed_at))
    .limit(limit);
  const now = Date.now();
  return rows.map((row) => ({
    draft_id: row.id,
    kind: row.kind,
    summary: row.preview.summary,
    status: row.status === 'undone' ? 'restored' : 'deleted',
    client_name: row.client_name,
    committed_at: row.committed_at?.toISOString() ?? null,
    undo_until: row.undo_until?.toISOString() ?? null,
    can_undo: row.status === 'committed' && row.has_backup && Boolean(row.undo_until && row.undo_until.getTime() > now),
  }));
}

/** Daily cleanup (Inngest): expire old drafts, drop backups after the undo window, purge old rows. */
export async function cleanUpDeletionDrafts(now = new Date()): Promise<{ expired: number; backups_dropped: number; purged: number }> {
  const expired = await db
    .update(mcpDrafts)
    .set({ status: 'expired', updated_at: now })
    .where(and(eq(mcpDrafts.status, 'ready'), lt(mcpDrafts.expires_at, now)))
    .returning({ id: mcpDrafts.id });
  const dropped = await db
    .update(mcpDrafts)
    .set({ backup: null, updated_at: now })
    .where(and(eq(mcpDrafts.status, 'committed'), lt(mcpDrafts.undo_until, now), sql`${mcpDrafts.backup} is not null`))
    .returning({ id: mcpDrafts.id });
  const purged = await db
    .delete(mcpDrafts)
    .where(lt(mcpDrafts.created_at, new Date(now.getTime() - DRAFT_RETENTION_MS)))
    .returning({ id: mcpDrafts.id });
  return { expired: expired.length, backups_dropped: dropped.length, purged: purged.length };
}
