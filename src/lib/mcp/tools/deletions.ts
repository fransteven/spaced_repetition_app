import { z } from 'zod';

import { defineTool, type AnyTool } from '@/lib/mcp/registry';
import type { ToolOutput } from '@/lib/mcp/results';
import type { McpDraftKind } from '@/lib/db/schema';
import {
  MAX_CARDS_PER_DELETION,
  cancelDeletion,
  commitDeletion,
  listRecentDeletions,
  prepareDeletion,
  undoDeletion,
  type PreparedDeletion,
} from '@/lib/services/mcp-draft-service';
import type { ToolContext } from '@/lib/mcp/registry';
import { DbIdSchema } from '@/lib/validations';

const DraftIdSchema = DbIdSchema.describe('draft_id returned by a prepare_delete_* tool');
const NOT_FOUND_DRAFT = 'Deletion draft not found';

const PREPARE_NOTE =
  'Nothing is deleted yet. Show the preview to the user and wait for an explicit yes before calling commit_delete.';

async function prepare(kind: McpDraftKind, ids: string[], ctx: ToolContext): Promise<ToolOutput> {
  const draft: PreparedDeletion = await prepareDeletion(ctx.actor, kind, ids);
  const lines = [
    draft.preview.summary,
    ...draft.preview.effects.map((effect) => `- ${effect}`),
    '',
    PREPARE_NOTE,
    `To confirm: commit_delete with draft_id "${draft.draft_id}", expected_name "${draft.expected_name}", expected_count ${draft.expected_count} and user_confirmed true. Expires at ${draft.expires_at}.`,
  ];
  return { summary: lines.join('\n'), data: { ...draft } };
}

const prepareAnnotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false };

export const deletionTools: AnyTool[] = [
  defineTool({
    name: 'prepare_delete_cards',
    title: 'Prepare card deletion',
    description: `Step 1 of 2 to delete cards: returns a preview and a draft_id. Deletes nothing. Up to ${MAX_CARDS_PER_DELETION} cards.`,
    access: 'write',
    notFound: 'Card not found',
    inputSchema: {
      card_ids: z.array(DbIdSchema).min(1).max(MAX_CARDS_PER_DELETION).describe('Ids of the cards to delete'),
    },
    annotations: prepareAnnotations,
    handler: ({ card_ids }, ctx) => prepare('delete_cards', card_ids, ctx),
  }),

  defineTool({
    name: 'prepare_delete_deck',
    title: 'Prepare deck deletion',
    description: 'Step 1 of 2 to delete a deck with all its cards and progress: returns a preview and a draft_id. Deletes nothing.',
    access: 'write',
    notFound: 'Deck not found',
    inputSchema: { deck_id: DbIdSchema.describe('Deck id (from list_decks)') },
    annotations: prepareAnnotations,
    handler: ({ deck_id }, ctx) => prepare('delete_deck', [deck_id], ctx),
  }),

  defineTool({
    name: 'prepare_delete_canvas',
    title: 'Prepare canvas deletion',
    description: 'Step 1 of 2 to delete an HTML canvas: returns a preview and a draft_id. Deletes nothing.',
    access: 'write',
    notFound: 'Canvas not found',
    inputSchema: { canvas_id: DbIdSchema.describe('Canvas id (from list_canvases)') },
    annotations: prepareAnnotations,
    handler: ({ canvas_id }, ctx) => prepare('delete_canvas', [canvas_id], ctx),
  }),

  defineTool({
    name: 'prepare_delete_mind_map',
    title: 'Prepare mind map deletion',
    description: 'Step 1 of 2 to delete a mind map: returns a preview and a draft_id. Deletes nothing.',
    access: 'write',
    notFound: 'Mind map not found',
    inputSchema: { mind_map_id: DbIdSchema.describe('Mind map id (from list_mind_maps)') },
    annotations: prepareAnnotations,
    handler: ({ mind_map_id }, ctx) => prepare('delete_mind_map', [mind_map_id], ctx),
  }),

  defineTool({
    name: 'commit_delete',
    title: 'Confirm deletion',
    description:
      'Step 2 of 2: carry out a prepared deletion. Only after the user explicitly said yes to the preview. Echo expected_name and expected_count exactly as the preview gave them. Never set user_confirmed on your own.',
    access: 'write',
    notFound: NOT_FOUND_DRAFT,
    inputSchema: {
      draft_id: DraftIdSchema,
      expected_name: z.string().trim().min(1).max(500).describe('expected_name from the preview'),
      expected_count: z.number().int().min(0).describe('expected_count from the preview'),
      user_confirmed: z.boolean().describe('true only if the user explicitly approved this deletion'),
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    async handler({ draft_id, expected_name, expected_count, user_confirmed }, { actor }) {
      const outcome = await commitDeletion(actor, draft_id, { name: expected_name, count: expected_count }, user_confirmed);
      switch (outcome.status) {
        case 'deleted': {
          const undo = outcome.receipt.undo_until
            ? `It can be undone until ${outcome.receipt.undo_until} with undo_delete (draft_id "${outcome.draft_id}").`
            : 'It cannot be undone.';
          return { summary: `Deleted. ${undo}`, data: { ...outcome } };
        }
        case 'already_deleted':
          return { summary: 'This deletion was already carried out; nothing more was deleted.', data: { ...outcome } };
        case 'mismatch':
          return {
            summary: `Not deleted: the values do not match the preview (${outcome.diffs
              .map((diff) => `${diff.field} should be ${JSON.stringify(diff.draft_value)}`)
              .join('; ')}). Check with the user that this is the right target.`,
            data: { ...outcome },
          };
        case 'confirmation_required':
          return {
            summary: `Not deleted: the user has not confirmed. Show them this and ask: ${outcome.preview.summary}`,
            data: { ...outcome },
          };
        case 'expired':
          return { summary: 'Not deleted: the draft expired. Prepare it again.', data: { ...outcome } };
        case 'stale':
          return { summary: 'Not deleted: the target changed after the preview. Prepare it again and show the new preview.', data: { ...outcome } };
        case 'not_ready':
          return { summary: `Not deleted: this draft is ${outcome.current_status}.`, data: { ...outcome } };
      }
    },
  }),

  defineTool({
    name: 'cancel_delete',
    title: 'Cancel deletion',
    description: 'Discard a prepared deletion that was not carried out.',
    access: 'write',
    notFound: NOT_FOUND_DRAFT,
    inputSchema: { draft_id: DraftIdSchema },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async handler({ draft_id }, { actor }) {
      const result = await cancelDeletion(actor, draft_id);
      return {
        summary: result.status === 'cancelled' ? 'Cancelled. Nothing was deleted.' : `Cannot cancel: this draft is ${result.current_status}.`,
        data: { draft_id, ...result },
      };
    },
  }),

  defineTool({
    name: 'undo_delete',
    title: 'Undo deletion',
    description: 'Restore everything a commit_delete removed (same ids, study progress included), within 7 days.',
    access: 'write',
    notFound: NOT_FOUND_DRAFT,
    inputSchema: { draft_id: DraftIdSchema },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async handler({ draft_id }, { actor }) {
      const outcome = await undoDeletion(actor, draft_id);
      if (outcome.status === 'already_restored') {
        return { summary: 'This deletion was already undone.', data: { ...outcome } };
      }
      const r = outcome.restored;
      const parts = [
        r.decks ? `${r.decks} deck(s)` : '',
        r.cards ? `${r.cards} card(s)` : '',
        r.canvases ? `${r.canvases} canvas(es)` : '',
        r.mind_maps ? `${r.mind_maps} mind map(s)` : '',
      ].filter(Boolean);
      return { summary: `Restored ${parts.join(', ') || 'the deleted items'}.`, data: { ...outcome } };
    },
  }),

  defineTool({
    name: 'list_deletions',
    title: 'List recent deletions',
    description: 'Recent deletions made through AI assistants, newest first, and whether each can still be undone.',
    access: 'read',
    inputSchema: {
      limit: z.number().int().min(1).max(50).optional().describe('How many to return (default 20)'),
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    async handler({ limit }, { actor }) {
      const items = await listRecentDeletions(actor.userId, limit ?? 20);
      const summary =
        items.length === 0
          ? 'No deletions yet.'
          : items
              .map((item) => `- ${item.summary} — ${item.status}${item.can_undo ? ` (undo until ${item.undo_until}, draft_id ${item.draft_id})` : ''}`)
              .join('\n');
      return { summary, data: { deletions: items } };
    },
  }),
];
