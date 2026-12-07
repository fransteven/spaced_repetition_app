import { randomUUID } from 'node:crypto';
import { z } from 'zod';

import { defineTool, type AnyTool } from '@/lib/mcp/registry';
import { getDashboardData } from '@/lib/services/dashboard-service';
import { getStudySession, submitReview } from '@/lib/services/study-service';
import { DbIdSchema } from '@/lib/validations';

const RATINGS = ['again', 'hard', 'good', 'easy'] as const;

function days(value: number): string {
  if (value < 1) return 'today';
  return value === 1 ? '1 day' : `${Math.round(value)} days`;
}

export const studyTools: AnyTool[] = [
  defineTool({
    name: 'get_study_overview',
    title: 'Study overview',
    description: "The user's study status: cards due today, streak, reviews done today and progress per deck.",
    access: 'read',
    inputSchema: {},
    annotations: { readOnlyHint: true, openWorldHint: false },
    async handler(_args, { actor, links }) {
      const data = await getDashboardData(actor.userId);
      const decks = data.decks
        .map((deck) => ({ ...deck, study_url: links.study(deck.id) }))
        .sort((a, b) => b.due_count - a.due_count);
      const recent = data.heatmap.slice(-14).map((day) => ({ date: day.date, reviews: day.count }));
      const { stats } = data;
      const lines = [
        `${stats.dueToday} cards due today in ${stats.dueDeckCount} deck(s). Streak: ${stats.streakDays} day(s). Reviewed today: ${stats.reviewedToday}. Mastered: ${stats.masteredTotal}.`,
        ...decks.filter((deck) => deck.due_count > 0).map((deck) => `- ${deck.name}: ${deck.due_count} due, ${deck.mastery}% mastered — ${deck.study_url}`),
      ];
      return {
        summary: lines.join('\n'),
        data: {
          due_today: stats.dueToday,
          due_decks: stats.dueDeckCount,
          streak_days: stats.streakDays,
          reviewed_today: stats.reviewedToday,
          mastered_total: stats.masteredTotal,
          decks,
          last_14_days: recent,
        },
      };
    },
  }),

  defineTool({
    name: 'get_due_cards',
    title: 'Get cards to study',
    description:
      'The next cards of a study session for a deck, in the app\'s order (learning, weakest reviews, then new). To quiz the user, show only the front, wait for their answer, then reveal the back and call submit_review.',
    access: 'read',
    notFound: 'Deck not found',
    inputSchema: {
      deck_id: DbIdSchema.describe('Deck id (from list_decks)'),
      limit: z.number().int().min(1).max(20).optional().describe('How many cards (default 10)'),
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    async handler({ deck_id, limit }, { actor, links }) {
      const session = await getStudySession(actor.userId, deck_id);
      const cards = session.cards.slice(0, limit ?? 10).map((card) => ({
        card_id: card.card_id,
        front: card.front,
        back: card.back,
        state: card.state,
        has_images: Boolean(card.image_url_1 || card.image_url_2),
        next_interval_days: card.previews,
      }));
      return {
        summary:
          cards.length === 0
            ? `Nothing to study in "${session.deckName}" right now.`
            : `${cards.length} of ${session.cards.length} card(s) to study in "${session.deckName}". Ask one front at a time; keep the backs hidden until the user answers. Study in the app: ${links.study(deck_id)}`,
        data: { deck_name: session.deckName, total_in_session: session.cards.length, cards, study_url: links.study(deck_id) },
      };
    },
  }),

  defineTool({
    name: 'submit_review',
    title: 'Rate a card',
    description:
      'Record how well the user recalled a card (again = forgot, hard, good, easy). Updates its FSRS schedule exactly like the app. Rate honestly from the user\'s answer; send a client_review_id to make retries safe.',
    access: 'write',
    notFound: 'Card not found',
    inputSchema: {
      card_id: DbIdSchema.describe('Card id from get_due_cards'),
      rating: z.enum(RATINGS).describe('again, hard, good or easy'),
      client_review_id: z.uuid().optional().describe('A UUID you generate per review; repeating it never counts twice'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async handler({ card_id, rating, client_review_id }, { actor }) {
      const result = await submitReview(actor.userId, card_id, rating, client_review_id ?? randomUUID());
      return {
        summary: `Rated ${rating}. Next review in ${days(result.scheduled_days)} (${result.due_date.toISOString().slice(0, 10)}).`,
        data: { card_id, rating, scheduled_days: result.scheduled_days, due_date: result.due_date.toISOString(), state: result.schedule.state },
      };
    },
  }),
];
