import { z } from 'zod';

import { CANVAS_GUIDE } from '@/lib/mcp/guides';
import { defineTool, type AnyTool } from '@/lib/mcp/registry';
import { ServiceError } from '@/lib/services/service-error';
import {
  createCanvas,
  getCanvasSourceForUser,
  getCanvasUsage,
  listCanvases,
  updateCanvas,
  type CanvasMeta,
} from '@/lib/services/canvas-service';
import { CanvasHtmlSchema, CanvasTitleSchema, DbIdSchema } from '@/lib/validations';
import type { Links } from '@/lib/mcp/links';

/** HTML above this size is not returned by get_canvas: it would flood the model's context. */
const MAX_HTML_RETURNED_BYTES = 400 * 1024;
const NOT_FOUND = 'Canvas not found';
const CanvasIdSchema = DbIdSchema.describe('Canvas id (from list_canvases or create_canvas)');
const DescriptionSchema = z.string().trim().max(500);

function kb(bytes: number): number {
  return Math.round((bytes / 1024) * 10) / 10;
}

function describeCanvas(canvas: Pick<CanvasMeta, 'id' | 'title' | 'description' | 'deck_id' | 'size_bytes' | 'source' | 'updated_at'>, links: Links): Record<string, unknown> {
  return {
    id: canvas.id,
    title: canvas.title,
    description: canvas.description,
    deck_id: canvas.deck_id,
    size_kb: kb(canvas.size_bytes),
    source: canvas.source,
    updated_at: canvas.updated_at.toISOString(),
    url: links.canvas(canvas.id),
  };
}

export const canvasTools: AnyTool[] = [
  defineTool({
    name: 'create_canvas',
    title: 'Create canvas',
    description: `Save an interactive HTML explainer ("canvas") to the user's NeuroCards account and get its link. It shows up in Mind maps → Canvases, optionally linked to a deck.\n${CANVAS_GUIDE}`,
    access: 'write',
    notFound: 'Deck not found',
    inputSchema: {
      html: CanvasHtmlSchema.describe('The complete, self-contained HTML document'),
      title: CanvasTitleSchema.optional().describe('Title. Defaults to the document <title>.'),
      description: DescriptionSchema.optional().describe('One line about what the canvas explains'),
      deck_id: DbIdSchema.optional().describe('Link the canvas to this deck (from list_decks)'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    async handler({ html, title, description, deck_id }, { actor, links }) {
      const canvas = await createCanvas(actor.userId, { html, title, description, deck_id, fallbackTitle: 'Canvas from AI' }, 'mcp');
      const usage = await getCanvasUsage(actor.userId);
      return {
        summary: `Saved canvas "${canvas.title}" (${kb(canvas.size_bytes)} KB). Open it: ${links.canvas(canvas.id)}`,
        data: {
          ...describeCanvas(canvas, links),
          canvases_left: usage.canvases_left,
          mb_left: Math.round((usage.bytes_left / (1024 * 1024)) * 10) / 10,
        },
      };
    },
  }),

  defineTool({
    name: 'list_canvases',
    title: 'List canvases',
    description: "List the user's HTML canvases (newest first) without their HTML. Filter by deck or by words in the title or description.",
    access: 'read',
    notFound: 'Deck not found',
    inputSchema: {
      deck_id: DbIdSchema.optional().describe('Only canvases linked to this deck'),
      query: z.string().trim().max(100).optional().describe('Words to find in titles and descriptions'),
      limit: z.number().int().min(1).max(100).optional().describe('How many to return (default 30)'),
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    async handler({ deck_id, query, limit }, { actor, links }) {
      const items = await listCanvases(actor.userId, { deckId: deck_id, query, limit: limit ?? 30 });
      const summary =
        items.length === 0
          ? 'No canvases found.'
          : items
              .map((canvas) => `- ${canvas.title}${canvas.deck_name ? ` (deck: ${canvas.deck_name})` : ''} — id ${canvas.id} — ${links.canvas(canvas.id)}`)
              .join('\n');
      return {
        summary,
        data: { canvases: items.map((canvas) => ({ ...describeCanvas(canvas, links), deck_name: canvas.deck_name })) },
      };
    },
  }),

  defineTool({
    name: 'get_canvas',
    title: 'Read canvas',
    description: `Read one canvas. Its HTML is only returned with include_html: true (needed before update_canvas) and only up to ${MAX_HTML_RETURNED_BYTES / 1024} KB.`,
    access: 'read',
    notFound: NOT_FOUND,
    inputSchema: {
      id: CanvasIdSchema,
      include_html: z.boolean().optional().describe('Also return the HTML source (default false)'),
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    async handler({ id, include_html }, { actor, links }) {
      const canvas = await getCanvasSourceForUser(actor.userId, id);
      const data: Record<string, unknown> = describeCanvas(canvas, links);
      if (include_html) {
        if (canvas.size_bytes > MAX_HTML_RETURNED_BYTES) {
          throw new ServiceError(
            'VALIDATION_ERROR',
            `This canvas is ${kb(canvas.size_bytes)} KB, too big to return. Write a new version and save it with update_canvas.`,
          );
        }
        data.html = canvas.html;
      }
      return {
        summary: include_html
          ? `Canvas "${canvas.title}" (${kb(canvas.size_bytes)} KB) — ${links.canvas(canvas.id)}\n\n${canvas.html}`
          : `Canvas "${canvas.title}" (${kb(canvas.size_bytes)} KB) — ${links.canvas(canvas.id)}`,
        data,
      };
    },
  }),

  defineTool({
    name: 'update_canvas',
    title: 'Update canvas',
    description: `Replace the HTML, title or description of a canvas, or link it to another deck. Send the complete new HTML, not a diff.\n${CANVAS_GUIDE}`,
    access: 'write',
    notFound: NOT_FOUND,
    inputSchema: {
      id: CanvasIdSchema,
      html: CanvasHtmlSchema.optional().describe('The complete new HTML document'),
      title: CanvasTitleSchema.optional().describe('New title'),
      description: DescriptionSchema.optional().describe('New description'),
      deck_id: DbIdSchema.optional().describe('Link the canvas to this deck'),
      detach_deck: z.boolean().optional().describe('Remove the link to its deck'),
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    async handler({ id, html, title, description, deck_id, detach_deck }, { actor, links }) {
      if (deck_id && detach_deck) {
        throw new ServiceError('VALIDATION_ERROR', 'Send either deck_id or detach_deck, not both.');
      }
      if (html === undefined && title === undefined && description === undefined && deck_id === undefined && !detach_deck) {
        throw new ServiceError('VALIDATION_ERROR', 'Send new html, title, description, deck_id or detach_deck.');
      }
      const canvas = await updateCanvas(actor.userId, id, {
        html,
        title,
        description,
        deck_id: detach_deck ? null : deck_id,
      });
      return {
        summary: `Updated canvas "${canvas.title}": ${links.canvas(canvas.id)}`,
        data: describeCanvas(canvas, links),
      };
    },
  }),
];
