import { CARD_GUIDE } from '@/lib/mcp/guides';
import { defineTool, type AnyTool } from '@/lib/mcp/registry';
import { ServiceError } from '@/lib/services/service-error';
import { createDeckForUser, getDeckDetailForUser, listDecksForUser, updateDeckForUser } from '@/lib/services/deck-service';
import { CreateDeckSchema, DbIdSchema } from '@/lib/validations';

const NOT_FOUND = 'Deck not found';
const DeckIdSchema = DbIdSchema.describe('Deck id (from list_decks or create_deck)');

export const deckTools: AnyTool[] = [
  defineTool({
    name: 'list_decks',
    title: 'List decks',
    description: "List the user's flashcard decks with their ids and card counts. Use it to pick the deck_id for create_cards.",
    access: 'read',
    notFound: NOT_FOUND,
    inputSchema: {},
    annotations: { readOnlyHint: true, openWorldHint: false },
    async handler(_args, { actor, links }) {
      const decks = await listDecksForUser(actor.userId);
      const items = decks.map((deck) => ({
        id: deck.id,
        name: deck.name,
        subject: deck.subject,
        total_cards: deck.total_cards,
        due_count: deck.due_count,
        mastered_count: deck.mastered_count,
        url: links.deck(deck.id),
      }));
      const summary =
        items.length === 0
          ? 'No decks yet. Create one with create_deck.'
          : items.map((deck) => `- ${deck.name} (${deck.total_cards} cards, ${deck.due_count} due) — id ${deck.id}`).join('\n');
      return { summary, data: { decks: items } };
    },
  }),

  defineTool({
    name: 'get_deck',
    title: 'Read deck',
    description: 'Read one deck: description, subject, card counts by study progress and its links.',
    access: 'read',
    notFound: NOT_FOUND,
    inputSchema: { deck_id: DeckIdSchema },
    annotations: { readOnlyHint: true, openWorldHint: false },
    async handler({ deck_id }, { actor, links }) {
      const deck = await getDeckDetailForUser(actor.userId, deck_id);
      const data = {
        id: deck.id,
        name: deck.name,
        description: deck.description,
        subject: deck.subject,
        total_cards: deck.total_cards,
        due_count: deck.due_count,
        learning_count: deck.learning_count,
        mastered_count: deck.mastered_count,
        last_review: deck.last_review,
        url: links.deck(deck.id),
        study_url: links.study(deck.id),
      };
      return {
        summary: `${deck.name}: ${deck.total_cards} cards (${deck.due_count} due, ${deck.mastered_count} mastered). Open: ${data.url} · Study: ${data.study_url}`,
        data,
      };
    },
  }),

  defineTool({
    name: 'create_deck',
    title: 'Create deck',
    description: `Create a new flashcard deck. Prefer an existing deck from list_decks when one fits the topic.\n${CARD_GUIDE}`,
    access: 'write',
    notFound: NOT_FOUND,
    inputSchema: {
      name: CreateDeckSchema.shape.name.describe('Deck name'),
      description: CreateDeckSchema.shape.description.describe('What the deck covers'),
      subject: CreateDeckSchema.shape.subject.optional().describe('Subject label, e.g. "English" or "Science". Defaults to "Custom".'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    async handler({ name, description, subject }, { actor, links }) {
      const deck = await createDeckForUser(actor.userId, { name, description, subject: subject ?? 'Custom' });
      return {
        summary: `Created deck "${deck.name}" — id ${deck.id} — ${links.deck(deck.id)}`,
        data: { id: deck.id, name: deck.name, subject: deck.subject, url: links.deck(deck.id) },
      };
    },
  }),

  defineTool({
    name: 'update_deck',
    title: 'Update deck',
    description: 'Rename a deck or change its description or subject. Cards and study progress are not touched.',
    access: 'write',
    notFound: NOT_FOUND,
    inputSchema: {
      deck_id: DeckIdSchema,
      name: CreateDeckSchema.shape.name.optional().describe('New name'),
      description: CreateDeckSchema.shape.description.describe('New description'),
      subject: CreateDeckSchema.shape.subject.optional().describe('New subject label'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async handler({ deck_id, name, description, subject }, { actor, links }) {
      if (name === undefined && description === undefined && subject === undefined) {
        throw new ServiceError('VALIDATION_ERROR', 'Send a new name, description or subject.');
      }
      const deck = await updateDeckForUser(actor.userId, deck_id, { name, description, subject });
      return {
        summary: `Updated deck "${deck.name}": ${links.deck(deck.id)}`,
        data: { id: deck.id, name: deck.name, description: deck.description, subject: deck.subject, url: links.deck(deck.id) },
      };
    },
  }),
];
