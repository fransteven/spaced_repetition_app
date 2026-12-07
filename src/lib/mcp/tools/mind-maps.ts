import { z } from 'zod';

import { MIND_MAP_GUIDE } from '@/lib/mcp/guides';
import { defineTool, type AnyTool } from '@/lib/mcp/registry';
import { ServiceError } from '@/lib/services/service-error';
import { createMindMap, getMindMapForUser, listMindMaps, updateMindMap, type MindMap } from '@/lib/services/mind-map-service';
import { DbIdSchema, MindMapMarkdownSchema, MindMapTitleSchema } from '@/lib/validations';
import type { Links } from '@/lib/mcp/links';

const NOT_FOUND = 'Mind map not found';
const IdSchema = DbIdSchema.describe('Mind map id (from list_mind_maps or create_mind_map)');

function describeMap(map: Pick<MindMap, 'id' | 'title' | 'node_count' | 'updated_at'>, links: Links): Record<string, unknown> {
  return {
    id: map.id,
    title: map.title,
    url: links.mindMap(map.id),
    node_count: map.node_count,
    updated_at: map.updated_at.toISOString(),
  };
}

export const mindMapTools: AnyTool[] = [
  defineTool({
    name: 'create_mind_map',
    title: 'Create mind map',
    description: `Save a new mind map (mental model of one topic) to the user's NeuroCards account and get its link.\n${MIND_MAP_GUIDE}`,
    access: 'write',
    notFound: NOT_FOUND,
    inputSchema: {
      title: MindMapTitleSchema.optional().describe('Short title. Defaults to the "# " heading.'),
      markdown: MindMapMarkdownSchema.describe('The whole map as a Markdown outline'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    async handler({ title, markdown }, { actor, links }) {
      const map = await createMindMap(actor.userId, { title, markdown }, 'mcp');
      return {
        summary: `Saved "${map.title}" (${map.node_count} nodes). Open it: ${links.mindMap(map.id)}`,
        data: describeMap(map, links),
      };
    },
  }),

  defineTool({
    name: 'list_mind_maps',
    title: 'List mind maps',
    description: "List the user's mind maps, newest first. Optionally filter by words in the title or content.",
    access: 'read',
    notFound: NOT_FOUND,
    inputSchema: {
      query: z.string().trim().max(100).optional().describe('Text to search in titles and content'),
      limit: z.number().int().min(1).max(50).optional().describe('How many to return (default 20)'),
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    async handler({ query, limit }, { actor, links }) {
      const maps = await listMindMaps(actor.userId, { query, limit: limit ?? 20 });
      const items = maps.map((map) => describeMap(map, links));
      const summary =
        maps.length === 0
          ? 'No mind maps found.'
          : maps.map((map) => `- ${map.title} (${map.node_count} nodes) — id ${map.id} — ${links.mindMap(map.id)}`).join('\n');
      return { summary, data: { mind_maps: items } };
    },
  }),

  defineTool({
    name: 'get_mind_map',
    title: 'Read mind map',
    description: 'Read one mind map, including its full Markdown outline (use it before updating the map).',
    access: 'read',
    notFound: NOT_FOUND,
    inputSchema: { id: IdSchema },
    annotations: { readOnlyHint: true, openWorldHint: false },
    async handler({ id }, { actor, links }) {
      const map = await getMindMapForUser(actor.userId, id);
      return {
        summary: `# ${map.title}\nLink: ${links.mindMap(map.id)}\n\n${map.markdown}`,
        data: { ...describeMap(map, links), markdown: map.markdown },
      };
    },
  }),

  defineTool({
    name: 'update_mind_map',
    title: 'Update mind map',
    description: `Replace the title and/or the whole Markdown outline of an existing mind map. Send the complete new outline, not a diff.\n${MIND_MAP_GUIDE}`,
    access: 'write',
    notFound: NOT_FOUND,
    inputSchema: {
      id: IdSchema,
      title: MindMapTitleSchema.optional().describe('New title'),
      markdown: MindMapMarkdownSchema.optional().describe('The complete new outline'),
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    async handler({ id, title, markdown }, { actor, links }) {
      if (title === undefined && markdown === undefined) {
        throw new ServiceError('VALIDATION_ERROR', 'Send a new title, a new markdown outline, or both.');
      }
      const map = await updateMindMap(actor.userId, id, { title, markdown });
      return {
        summary: `Updated "${map.title}" (${map.node_count} nodes): ${links.mindMap(map.id)}`,
        data: describeMap(map, links),
      };
    },
  }),
];
