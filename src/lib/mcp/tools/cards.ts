import { z } from 'zod';

import { CARD_GUIDE } from '@/lib/mcp/guides';
import { defineTool, type AnyTool } from '@/lib/mcp/registry';
import { preview } from '@/lib/mcp/results';
import { normalizeFront } from '@/lib/search';
import { ServiceError } from '@/lib/services/service-error';
import {
  createCardsForUser,
  getCardDetailForUser,
  getDeckFrontIndex,
  listCardsPageForUser,
  listTagsForUser,
  moveCardsForUser,
  updateCardForUser,
  updateCardsForUser,
  type CardPageItem,
} from '@/lib/services/card-service';
import { CardStateSchema, CardTagsSchema, CreateCardSchema, DbIdSchema } from '@/lib/validations';
import type { Links } from '@/lib/mcp/links';

/**
 * Deck and flashcard tools. Every write goes through the same services as the UI, so ids come
 * from the database and each new card gets its FSRS schedule row. No tool takes a user id, and
 * none sets due dates or stability: those only change through reviews.
 */

const MAX_CARDS_PER_CALL = 50;
const MAX_MOVE = 100;
const CARD_NOT_FOUND = 'Card not found';
const DECK_NOT_FOUND = 'Deck not found';

const CardIdSchema = DbIdSchema.describe('Card id (from list_cards, search_cards or create_cards)');
const TagsSchema = CardTagsSchema.describe('Topic tags, short lowercase words');
const FrontSchema = CreateCardSchema.shape.front;
const BackSchema = CreateCardSchema.shape.back;

const NewCardSchema = z.object({
  front: FrontSchema.describe('The question or cue'),
  back: BackSchema.describe('The answer'),
  tags: TagsSchema.optional(),
});

const CardPatchSchema = z.object({
  id: CardIdSchema,
  front: FrontSchema.optional().describe('New question or cue'),
  back: BackSchema.optional().describe('New answer'),
  tags: TagsSchema.optional().describe('New full list of tags (replaces the old one)'),
});

const filterShape = {
  query: z.string().trim().max(100).optional().describe('Words to find in fronts, backs or tags'),
  tag: z.string().trim().min(1).max(40).optional().describe('Only cards with this tag'),
  state: CardStateSchema.optional().describe('Only cards in this study state'),
  offset: z.number().int().min(0).max(100_000).optional().describe('Skip this many cards (for the next page)'),
  include_back: z.boolean().optional().describe('Also return the full answers (default false)'),
};

function describeCard(card: CardPageItem, includeBack: boolean, withDeck: boolean): Record<string, unknown> {
  return {
    id: card.id,
    ...(withDeck ? { deck_id: card.deck_id, deck_name: card.deck_name } : {}),
    front: includeBack ? card.front : preview(card.front),
    ...(includeBack ? { back: card.back } : {}),
    tags: card.tags ?? [],
    state: card.state ?? 'new',
    due_date: card.due_date?.toISOString() ?? null,
  };
}

function pageSummary(total: number, shown: number, offset: number, label: string): string {
  if (total === 0) return `No cards ${label}.`;
  const range = shown === 0 ? `none from offset ${offset}` : `showing ${offset + 1}–${offset + shown}`;
  return `${total} card(s) ${label}, ${range}.`;
}

function cardLine(card: CardPageItem, includeBack: boolean, withDeck: boolean): string {
  const deck = withDeck ? ` (${card.deck_name})` : '';
  const back = includeBack ? `\n  → ${preview(card.back, 400)}` : '';
  return `- ${preview(card.front)} [${card.state ?? 'new'}]${deck} — id ${card.id}${back}`;
}

function nextOffset(total: number, offset: number, shown: number): number | null {
  return offset + shown < total ? offset + shown : null;
}

function studyLinks(links: Links, deckId: string): { url: string; study_url: string } {
  return { url: links.deck(deckId), study_url: links.study(deckId) };
}

export const cardTools: AnyTool[] = [
  defineTool({
    name: 'list_cards',
    title: 'List cards',
    description:
      'List the cards of one deck, oldest first, with paging and optional filters. Use include_back to read the answers (e.g. to review or fix a deck).',
    access: 'read',
    notFound: DECK_NOT_FOUND,
    inputSchema: {
      deck_id: DbIdSchema.describe('Deck id (from list_decks)'),
      ...filterShape,
      limit: z.number().int().min(1).max(200).optional().describe('How many to return (default 50)'),
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    async handler({ deck_id, query, tag, state, offset, include_back, limit }, { actor }) {
      const start = offset ?? 0;
      const includeBack = include_back ?? false;
      const page = await listCardsPageForUser(actor.userId, {
        deckId: deck_id, query, tag, state, limit: limit ?? 50, offset: start,
      });
      const label = query ? `matching "${query}" in this deck` : 'in this deck';
      return {
        summary: [pageSummary(page.total, page.items.length, start, label), ...page.items.map((card) => cardLine(card, includeBack, false))].join('\n'),
        data: {
          total: page.total,
          next_offset: nextOffset(page.total, start, page.items.length),
          cards: page.items.map((card) => describeCard(card, includeBack, false)),
        },
      };
    },
  }),

  defineTool({
    name: 'search_cards',
    title: 'Search cards',
    description:
      'Search cards across all of the user\'s decks by words, tag or study state. Use it to find duplicates before adding cards and to find cards to fix or move.',
    access: 'read',
    notFound: DECK_NOT_FOUND,
    inputSchema: {
      ...filterShape,
      limit: z.number().int().min(1).max(100).optional().describe('How many to return (default 25)'),
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    async handler({ query, tag, state, offset, include_back, limit }, { actor }) {
      const start = offset ?? 0;
      const includeBack = include_back ?? false;
      const page = await listCardsPageForUser(actor.userId, { query, tag, state, limit: limit ?? 25, offset: start });
      const label = query ? `matching "${query}"` : 'found';
      return {
        summary: [pageSummary(page.total, page.items.length, start, label), ...page.items.map((card) => cardLine(card, includeBack, true))].join('\n'),
        data: {
          total: page.total,
          next_offset: nextOffset(page.total, start, page.items.length),
          cards: page.items.map((card) => describeCard(card, includeBack, true)),
        },
      };
    },
  }),

  defineTool({
    name: 'get_card',
    title: 'Read card',
    description: 'Read one card in full: front, back, tags, deck, study progress and the book passage it came from, if any.',
    access: 'read',
    notFound: CARD_NOT_FOUND,
    inputSchema: { id: CardIdSchema },
    annotations: { readOnlyHint: true, openWorldHint: false },
    async handler({ id }, { actor, links }) {
      const card = await getCardDetailForUser(actor.userId, id);
      const schedule = card.schedule
        ? {
            ...card.schedule,
            due_date: card.schedule.due_date.toISOString(),
            last_review: card.schedule.last_review?.toISOString() ?? null,
          }
        : null;
      const progress = schedule ? `${schedule.state}, due ${schedule.due_date.slice(0, 10)}` : 'new';
      return {
        summary: `Front: ${card.front}\nBack: ${card.back}\nTags: ${card.tags.join(', ') || '—'} · Deck: ${card.deck_name} · ${progress}`,
        data: {
          id: card.id,
          deck_id: card.deck_id,
          deck_name: card.deck_name,
          front: card.front,
          back: card.back,
          tags: card.tags,
          has_images: Boolean(card.image_url_1 || card.image_url_2),
          schedule,
          source: card.source ? { book_id: card.source.book_id, book_title: card.source.book_title } : null,
          deck_url: links.deck(card.deck_id),
        },
      };
    },
  }),

  defineTool({
    name: 'create_cards',
    title: 'Create flashcards',
    description: `Add 1–${MAX_CARDS_PER_CALL} flashcards to one deck. NeuroCards assigns the ids and schedules each card as new for study. Cards whose front already exists in the deck are skipped unless skip_duplicates is false.\n${CARD_GUIDE}`,
    access: 'write',
    notFound: DECK_NOT_FOUND,
    inputSchema: {
      deck_id: DbIdSchema.describe('Deck id (from list_decks or create_deck)'),
      cards: z.array(NewCardSchema).min(1).max(MAX_CARDS_PER_CALL).describe('The cards to add'),
      skip_duplicates: z.boolean().optional().describe('Skip cards whose front is already in the deck (default true)'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    async handler({ deck_id, cards, skip_duplicates }, { actor, links }) {
      const existing = skip_duplicates === false ? new Map<string, string>() : await getDeckFrontIndex(actor.userId, deck_id);
      const seen = new Set<string>();
      const toCreate: { front: string; back: string; tags: string[] }[] = [];
      const skipped: { front: string; existing_id: string | null }[] = [];

      for (const card of cards) {
        const key = normalizeFront(card.front);
        if (skip_duplicates !== false && (existing.has(key) || seen.has(key))) {
          skipped.push({ front: preview(card.front), existing_id: existing.get(key) ?? null });
          continue;
        }
        seen.add(key);
        toCreate.push({ front: card.front, back: card.back, tags: card.tags ?? [] });
      }

      const created = toCreate.length > 0 ? await createCardsForUser(actor.userId, deck_id, toCreate) : [];
      const { url, study_url } = studyLinks(links, deck_id);
      const skippedNote = skipped.length > 0 ? ` Skipped ${skipped.length} duplicate(s).` : '';
      return {
        summary:
          created.length > 0
            ? `Added ${created.length} card(s).${skippedNote} Study them: ${study_url}`
            : `No cards added: all ${skipped.length} already exist in this deck. Deck: ${url}`,
        data: {
          deck_id,
          created: created.map((card) => ({ id: card.id, front: preview(card.front) })),
          skipped,
          deck_url: url,
          study_url,
        },
      };
    },
  }),

  defineTool({
    name: 'update_card',
    title: 'Update flashcard',
    description: `Fix the front, back or tags of an existing card (id from list_cards or search_cards). Its study progress is kept.\n${CARD_GUIDE}`,
    access: 'write',
    notFound: CARD_NOT_FOUND,
    inputSchema: {
      id: CardIdSchema,
      front: FrontSchema.optional().describe('New question or cue'),
      back: BackSchema.optional().describe('New answer'),
      tags: TagsSchema.optional().describe('New full list of tags (replaces the old one)'),
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    async handler({ id, front, back, tags }, { actor }) {
      if (front === undefined && back === undefined && tags === undefined) {
        throw new ServiceError('VALIDATION_ERROR', 'Send a new front, back or tags.');
      }
      const card = await updateCardForUser(actor.userId, id, { front, back, tags });
      return {
        summary: `Updated card: ${preview(card.front)}`,
        data: { id: card.id, front: preview(card.front), tags: card.tags ?? [] },
      };
    },
  }),

  defineTool({
    name: 'update_cards',
    title: 'Update several flashcards',
    description: `Edit up to ${MAX_CARDS_PER_CALL} cards in one call, all or nothing. Each item changes the front, back and/or tags of one card; study progress is kept.`,
    access: 'write',
    notFound: CARD_NOT_FOUND,
    inputSchema: {
      cards: z.array(CardPatchSchema).min(1).max(MAX_CARDS_PER_CALL).describe('One entry per card to change'),
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    async handler({ cards }, { actor }) {
      const updated = await updateCardsForUser(actor.userId, cards);
      return {
        summary: `Updated ${updated.length} card(s).`,
        data: { updated: updated.map((card) => ({ id: card.id, front: preview(card.front), tags: card.tags ?? [] })) },
      };
    },
  }),

  defineTool({
    name: 'move_cards',
    title: 'Move flashcards',
    description: `Move up to ${MAX_MOVE} cards to another of the user's decks. Study progress and review history move with them.`,
    access: 'write',
    notFound: CARD_NOT_FOUND,
    inputSchema: {
      card_ids: z.array(CardIdSchema).min(1).max(MAX_MOVE).describe('Cards to move'),
      deck_id: DbIdSchema.describe('Destination deck id (from list_decks or create_deck)'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async handler({ card_ids, deck_id }, { actor, links }) {
      const result = await moveCardsForUser(actor.userId, card_ids, deck_id);
      const already = result.already_there > 0 ? ` (${result.already_there} were already there)` : '';
      return {
        summary: `Moved ${result.moved} card(s)${already}. Deck: ${links.deck(deck_id)}`,
        data: { ...result, deck_id, deck_url: links.deck(deck_id) },
      };
    },
  }),

  defineTool({
    name: 'list_tags',
    title: 'List tags',
    description: 'List the tags used on the user\'s cards with how many cards have each, optionally for one deck.',
    access: 'read',
    notFound: DECK_NOT_FOUND,
    inputSchema: {
      deck_id: DbIdSchema.optional().describe('Only tags in this deck'),
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    async handler({ deck_id }, { actor }) {
      const tags = await listTagsForUser(actor.userId, deck_id);
      return {
        summary: tags.length === 0 ? 'No tags yet.' : tags.map((item) => `- ${item.tag} (${item.count})`).join('\n'),
        data: { tags },
      };
    },
  }),
];
