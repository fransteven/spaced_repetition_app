import { eq, and, asc, count, desc, ilike, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';
import type { InferInsertModel } from 'drizzle-orm';
import { db } from '@/lib/db';
import { decks, cards, cardSchedules, cardSources, books } from '@/lib/db/schema';
import { ServiceError } from '@/lib/services/service-error';
import { assertDeckOwnership } from '@/lib/services/deck-service';
import { containsPattern, normalizeFront } from '@/lib/search';

type NewCard = InferInsertModel<typeof cards>;
export type CardState = 'new' | 'learning' | 'review' | 'relearning';

export interface CardListItem {
  id: string;
  deck_id: string;
  front: string;
  back: string;
  image_url_1: string | null;
  image_url_2: string | null;
  tags: string[] | null;
  created_at: Date;
  updated_at: Date;
  state: 'new' | 'learning' | 'review' | 'relearning' | null;
  stability: number | null;
  due_date: Date | null;
}

interface CardOwnershipRecord {
  id: string;
  deck_user_id: string;
}

async function getCardOwnershipRecord(cardId: string): Promise<CardOwnershipRecord | null> {
  const [card] = await db
    .select({
      id: cards.id,
      deck_user_id: decks.user_id,
    })
    .from(cards)
    .innerJoin(decks, eq(decks.id, cards.deck_id))
    .where(eq(cards.id, cardId));

  return card ?? null;
}

export async function assertCardOwnership(userId: string, cardId: string): Promise<void> {
  const card = await getCardOwnershipRecord(cardId);

  if (!card) {
    throw new ServiceError('NOT_FOUND', 'Card not found');
  }

  if (card.deck_user_id !== userId) {
    throw new ServiceError('FORBIDDEN', 'Access denied');
  }
}

export async function listCardsForDeck(userId: string, deckId: string): Promise<CardListItem[]> {
  const [deck] = await db
    .select({
      id: decks.id,
      user_id: decks.user_id,
    })
    .from(decks)
    .where(eq(decks.id, deckId));

  if (!deck) {
    throw new ServiceError('NOT_FOUND', 'Deck not found');
  }

  if (deck.user_id !== userId) {
    throw new ServiceError('FORBIDDEN', 'Access denied');
  }

  return db
    .select({
      id: cards.id,
      deck_id: cards.deck_id,
      front: cards.front,
      back: cards.back,
      image_url_1: cards.image_url_1,
      image_url_2: cards.image_url_2,
      tags: cards.tags,
      created_at: cards.created_at,
      updated_at: cards.updated_at,
      state: cardSchedules.state,
      stability: cardSchedules.stability,
      due_date: cardSchedules.due_date,
    })
    .from(cards)
    .leftJoin(
      cardSchedules,
      and(eq(cardSchedules.card_id, cards.id), eq(cardSchedules.user_id, userId))
    )
    .where(eq(cards.deck_id, deckId))
    .orderBy(cards.created_at);
}

type NewCardInput = Pick<NewCard, 'front' | 'back' | 'image_url_1' | 'image_url_2' | 'tags'>;

/**
 * Creates cards in one deck together with their `card_schedules` rows, atomically: a card
 * without a schedule never shows up in a study session. Ids come from the database.
 */
export async function createCardsForUser(
  userId: string,
  deckId: string,
  items: NewCardInput[]
): Promise<(typeof cards.$inferSelect)[]> {
  await assertDeckOwnership(userId, deckId);
  if (items.length === 0) return [];

  return db.transaction((tx) => insertCardsWithSchedules(tx, userId, deckId, items));
}

type CardTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Inserts cards and their "new" schedules inside the caller's transaction. Deck ownership must
 * already be checked. Ids always come from the database.
 */
export async function insertCardsWithSchedules(
  tx: CardTx,
  userId: string,
  deckId: string,
  items: NewCardInput[],
): Promise<(typeof cards.$inferSelect)[]> {
  if (items.length === 0) return [];
  const created = await tx
    .insert(cards)
    .values(items.map((item) => ({ ...item, deck_id: deckId })))
    .returning();

  const now = new Date();
  await tx.insert(cardSchedules).values(
    created.map((card) => ({ card_id: card.id, user_id: userId, state: 'new' as const, due_date: now }))
  );
  return created;
}

export async function createCardForUser(
  userId: string,
  data: NewCardInput & Pick<NewCard, 'deck_id'>
): Promise<typeof cards.$inferSelect> {
  const { deck_id, ...item } = data;
  const [newCard] = await createCardsForUser(userId, deck_id, [item]);
  return newCard;
}

export async function updateCardForUser(
  userId: string,
  cardId: string,
  data: Partial<Pick<NewCard, 'front' | 'back' | 'image_url_1' | 'image_url_2' | 'tags'>>
): Promise<typeof cards.$inferSelect> {
  await assertCardOwnership(userId, cardId);

  const [updatedCard] = await db
    .update(cards)
    .set({ ...data, updated_at: new Date() })
    .where(eq(cards.id, cardId))
    .returning();

  return updatedCard;
}

export async function deleteCardForUser(userId: string, cardId: string): Promise<void> {
  await assertCardOwnership(userId, cardId);

  await db.delete(cards).where(eq(cards.id, cardId));
}

// ── Paged search, detail, bulk edits and moves (used by the MCP server) ─────────────────────────

export interface CardPageQuery {
  /** Only this deck (ownership checked). Omit to search every deck of the user. */
  deckId?: string;
  /** Words to find in the front, back or tags. */
  query?: string;
  /** Exact tag, case-insensitive. */
  tag?: string;
  state?: CardState;
  limit: number;
  offset: number;
}

export interface CardPageItem extends CardListItem {
  deck_name: string;
}

export interface CardPage {
  total: number;
  items: CardPageItem[];
}

function cardFilters(userId: string, query: CardPageQuery): SQL | undefined {
  const conditions: (SQL | undefined)[] = [eq(decks.user_id, userId)];
  if (query.deckId) conditions.push(eq(cards.deck_id, query.deckId));
  if (query.query?.trim()) {
    const pattern = containsPattern(query.query);
    conditions.push(
      or(
        ilike(cards.front, pattern),
        ilike(cards.back, pattern),
        sql`array_to_string(${cards.tags}, ' ') ilike ${pattern}`,
      ),
    );
  }
  if (query.tag?.trim()) {
    conditions.push(sql`exists (select 1 from unnest(${cards.tags}) as card_tag(value) where lower(card_tag.value) = lower(${query.tag.trim()}))`);
  }
  if (query.state) {
    // A card without a schedule row has never been studied: it counts as new.
    conditions.push(
      query.state === 'new'
        ? or(eq(cardSchedules.state, 'new'), isNull(cardSchedules.state))
        : eq(cardSchedules.state, query.state),
    );
  }
  return and(...conditions);
}

/** One page of the user's cards, filtered in the database. Oldest first, so offsets stay stable. */
export async function listCardsPageForUser(userId: string, query: CardPageQuery): Promise<CardPage> {
  if (query.deckId) await assertDeckOwnership(userId, query.deckId);
  const where = cardFilters(userId, query);
  const scheduleJoin = and(eq(cardSchedules.card_id, cards.id), eq(cardSchedules.user_id, userId));

  const [totals, items] = await Promise.all([
    db
      .select({ total: count() })
      .from(cards)
      .innerJoin(decks, eq(decks.id, cards.deck_id))
      .leftJoin(cardSchedules, scheduleJoin)
      .where(where),
    db
      .select({
        id: cards.id,
        deck_id: cards.deck_id,
        deck_name: decks.name,
        front: cards.front,
        back: cards.back,
        image_url_1: cards.image_url_1,
        image_url_2: cards.image_url_2,
        tags: cards.tags,
        created_at: cards.created_at,
        updated_at: cards.updated_at,
        state: cardSchedules.state,
        stability: cardSchedules.stability,
        due_date: cardSchedules.due_date,
      })
      .from(cards)
      .innerJoin(decks, eq(decks.id, cards.deck_id))
      .leftJoin(cardSchedules, scheduleJoin)
      .where(where)
      .orderBy(asc(cards.created_at), asc(cards.id))
      .limit(query.limit)
      .offset(query.offset),
  ]);

  return { total: totals[0]?.total ?? 0, items };
}

export interface CardDetail {
  id: string;
  deck_id: string;
  deck_name: string;
  front: string;
  back: string;
  image_url_1: string | null;
  image_url_2: string | null;
  tags: string[];
  created_at: Date;
  updated_at: Date;
  schedule: {
    state: CardState;
    due_date: Date;
    stability: number;
    difficulty: number;
    reps: number;
    lapses: number;
    last_review: Date | null;
  } | null;
  source: { book_id: string; book_title: string; cfi_range: string } | null;
}

export async function getCardDetailForUser(userId: string, cardId: string): Promise<CardDetail> {
  const [row] = await db
    .select({
      id: cards.id,
      deck_id: cards.deck_id,
      deck_name: decks.name,
      deck_user_id: decks.user_id,
      front: cards.front,
      back: cards.back,
      image_url_1: cards.image_url_1,
      image_url_2: cards.image_url_2,
      tags: cards.tags,
      created_at: cards.created_at,
      updated_at: cards.updated_at,
      state: cardSchedules.state,
      due_date: cardSchedules.due_date,
      stability: cardSchedules.stability,
      difficulty: cardSchedules.difficulty,
      reps: cardSchedules.reps,
      lapses: cardSchedules.lapses,
      last_review: cardSchedules.last_review,
      source_book_id: cardSources.book_id,
      source_book_title: books.title,
      source_cfi: cardSources.cfi_range,
    })
    .from(cards)
    .innerJoin(decks, eq(decks.id, cards.deck_id))
    .leftJoin(cardSchedules, and(eq(cardSchedules.card_id, cards.id), eq(cardSchedules.user_id, userId)))
    .leftJoin(cardSources, eq(cardSources.card_id, cards.id))
    .leftJoin(books, eq(books.id, cardSources.book_id))
    .where(eq(cards.id, cardId));

  if (!row) throw new ServiceError('NOT_FOUND', 'Card not found');
  if (row.deck_user_id !== userId) throw new ServiceError('FORBIDDEN', 'Access denied');

  return {
    id: row.id,
    deck_id: row.deck_id,
    deck_name: row.deck_name,
    front: row.front,
    back: row.back,
    image_url_1: row.image_url_1,
    image_url_2: row.image_url_2,
    tags: row.tags ?? [],
    created_at: row.created_at,
    updated_at: row.updated_at,
    // Left join: every column is null when the card has no schedule row.
    schedule: row.state && row.due_date && row.stability !== null && row.difficulty !== null && row.reps !== null && row.lapses !== null
      ? {
          state: row.state,
          due_date: row.due_date,
          stability: row.stability,
          difficulty: row.difficulty,
          reps: row.reps,
          lapses: row.lapses,
          last_review: row.last_review,
        }
      : null,
    source:
      row.source_book_id && row.source_cfi
        ? { book_id: row.source_book_id, book_title: row.source_book_title ?? 'Book', cfi_range: row.source_cfi }
        : null,
  };
}

/**
 * Checks that every id is a card in one of the user's decks. Missing and foreign cards fail the
 * same way, so the error never confirms that another user's card exists.
 */
export async function assertCardsOwnership(userId: string, cardIds: readonly string[]): Promise<void> {
  const unique = [...new Set(cardIds)];
  if (unique.length === 0) return;
  const owned = await db
    .select({ id: cards.id })
    .from(cards)
    .innerJoin(decks, eq(decks.id, cards.deck_id))
    .where(and(inArray(cards.id, unique), eq(decks.user_id, userId)));
  if (owned.length !== unique.length) {
    const found = new Set(owned.map((card) => card.id));
    const missing = unique.find((id) => !found.has(id));
    throw new ServiceError('NOT_FOUND', `Card not found: ${missing}`);
  }
}

export interface CardPatch {
  id: string;
  front?: string;
  back?: string;
  tags?: string[];
}

/** Applies several card edits atomically: all of them or none. Study progress is kept. */
export async function updateCardsForUser(userId: string, patches: readonly CardPatch[]): Promise<(typeof cards.$inferSelect)[]> {
  const ids = patches.map((patch) => patch.id);
  if (new Set(ids).size !== ids.length) {
    throw new ServiceError('VALIDATION_ERROR', 'Each card can appear only once per call');
  }
  for (const patch of patches) {
    if (patch.front === undefined && patch.back === undefined && patch.tags === undefined) {
      throw new ServiceError('VALIDATION_ERROR', `Nothing to change for card ${patch.id}: send front, back or tags`);
    }
  }
  await assertCardsOwnership(userId, ids);

  return db.transaction(async (tx) => {
    const now = new Date();
    const updated: (typeof cards.$inferSelect)[] = [];
    for (const patch of patches) {
      const values: Partial<NewCard> = { updated_at: now };
      if (patch.front !== undefined) values.front = patch.front;
      if (patch.back !== undefined) values.back = patch.back;
      if (patch.tags !== undefined) values.tags = patch.tags;
      const [row] = await tx.update(cards).set(values).where(eq(cards.id, patch.id)).returning();
      updated.push(row);
    }
    return updated;
  });
}

/** Moves cards to another deck of the same user. Schedules and review history stay with the cards. */
export async function moveCardsForUser(
  userId: string,
  cardIds: readonly string[],
  targetDeckId: string,
): Promise<{ moved: number; already_there: number }> {
  await assertDeckOwnership(userId, targetDeckId);
  const unique = [...new Set(cardIds)];
  await assertCardsOwnership(userId, unique);

  const moved = await db
    .update(cards)
    .set({ deck_id: targetDeckId, updated_at: new Date() })
    .where(and(inArray(cards.id, unique), sql`${cards.deck_id} <> ${targetDeckId}`))
    .returning({ id: cards.id });

  return { moved: moved.length, already_there: unique.length - moved.length };
}

export interface TagCount {
  tag: string;
  count: number;
}

/** Tags in use, most used first. Counted in TypeScript: tags live in a text[] column. */
export async function listTagsForUser(userId: string, deckId?: string): Promise<TagCount[]> {
  if (deckId) await assertDeckOwnership(userId, deckId);
  const rows = await db
    .select({ tags: cards.tags })
    .from(cards)
    .innerJoin(decks, eq(decks.id, cards.deck_id))
    .where(deckId ? and(eq(decks.user_id, userId), eq(cards.deck_id, deckId)) : eq(decks.user_id, userId));

  const counts = new Map<string, number>();
  for (const row of rows) {
    for (const tag of new Set((row.tags ?? []).map((value) => value.trim().toLowerCase()).filter(Boolean))) {
      counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .map(([tag, total]) => ({ tag, count: total }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}

/** Normalized front → card id for one of the user's decks, to skip duplicate cards. */
export async function getDeckFrontIndex(userId: string, deckId: string): Promise<Map<string, string>> {
  await assertDeckOwnership(userId, deckId);
  const rows = await db
    .select({ id: cards.id, front: cards.front })
    .from(cards)
    .where(eq(cards.deck_id, deckId))
    .orderBy(desc(cards.created_at));
  const index = new Map<string, string>();
  for (const row of rows) index.set(normalizeFront(row.front), row.id);
  return index;
}
