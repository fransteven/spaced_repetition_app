import { ResourceTemplate, type McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ReadResourceResult } from '@modelcontextprotocol/sdk/types.js';

import type { McpActor } from '@/lib/mcp/actor';
import { GUIDES, type GuideTopic } from '@/lib/mcp/guides';
import type { Links } from '@/lib/mcp/links';
import { getCanvasSourceForUser, listCanvases } from '@/lib/services/canvas-service';
import { listCardsPageForUser } from '@/lib/services/card-service';
import { getDeckDetailForUser, listDecksForUser } from '@/lib/services/deck-service';
import { getMindMapForUser, listMindMaps } from '@/lib/services/mind-map-service';
import { ServiceError } from '@/lib/services/service-error';
import { DbIdSchema } from '@/lib/validations';

/**
 * Read-only context for clients that support resources (Claude Code `@neurocards:…`, claude.ai,
 * Gemini CLI): the writing guides, a canvas skeleton and the user's own decks, maps and canvases.
 */

const LIST_LIMIT = 50;
const DECK_CARD_LIMIT = 500;

export const CANVAS_TEMPLATE = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Topic — interactive explainer</title>
<style>
  :root { color-scheme: light dark; --bg: #ffffff; --fg: #1a1a1a; --muted: #666; --accent: #4f46e5; --card: #f4f4f5; }
  @media (prefers-color-scheme: dark) { :root { --bg: #111113; --fg: #ededed; --muted: #a1a1aa; --accent: #818cf8; --card: #1c1c1f; } }
  * { box-sizing: border-box; }
  body { margin: 0; font: 16px/1.5 system-ui, sans-serif; background: var(--bg); color: var(--fg); }
  main { max-width: 760px; margin: 0 auto; padding: 24px 16px 48px; }
  .card { background: var(--card); border-radius: 12px; padding: 16px; margin: 16px 0; }
  button { font: inherit; padding: 10px 16px; border-radius: 8px; border: 0; background: var(--accent); color: #fff; min-height: 44px; }
  input[type=range] { width: 100%; }
  .muted { color: var(--muted); }
</style>
</head>
<body>
<main>
  <h1>Topic</h1>
  <p class="muted">One sentence on what the learner will understand.</p>
  <section class="card">
    <label for="value">Change the value: <strong id="out">50</strong></label>
    <input id="value" type="range" min="0" max="100" value="50">
  </section>
  <section class="card">
    <p id="step">Step 1 of 3 — …</p>
    <button id="next" type="button">Next step</button>
  </section>
</main>
<script>
  const out = document.getElementById('out');
  document.getElementById('value').addEventListener('input', (event) => { out.textContent = event.target.value; });
  const steps = ['Step 1 of 3 — …', 'Step 2 of 3 — …', 'Step 3 of 3 — …'];
  let index = 0;
  document.getElementById('next').addEventListener('click', () => {
    index = (index + 1) % steps.length;
    document.getElementById('step').textContent = steps[index];
  });
</script>
</body>
</html>
`;

const GUIDE_RESOURCES: { slug: string; topic: GuideTopic }[] = [
  { slug: 'cards', topic: 'cards' },
  { slug: 'canvas', topic: 'canvas' },
  { slug: 'mind-maps', topic: 'mind_maps' },
  { slug: 'fsrs', topic: 'fsrs' },
  { slug: 'workflows', topic: 'workflows' },
];

function text(uri: URL, mimeType: string, body: string): ReadResourceResult {
  return { contents: [{ uri: uri.href, mimeType, text: body }] };
}

/** Same rule as the tools: a foreign or malformed id reads as not found. */
async function owned<T>(id: unknown, notFound: string, load: (id: string) => Promise<T>): Promise<T> {
  const parsed = DbIdSchema.safeParse(id);
  if (!parsed.success) throw new Error(notFound);
  try {
    return await load(parsed.data);
  } catch (error) {
    if (error instanceof ServiceError) throw new Error(error.code === 'FORBIDDEN' ? notFound : error.message);
    console.error('[mcp resource]', error);
    throw new Error('Something went wrong on NeuroCards. Try again.');
  }
}

function oneLine(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

export function registerResources(server: McpServer, actor: McpActor, links: Links): void {
  for (const { slug, topic } of GUIDE_RESOURCES) {
    const guide = GUIDES[topic];
    server.registerResource(
      `guide-${slug}`,
      `neurocards://guides/${slug}`,
      { title: guide.title, description: `Guide: ${guide.title}`, mimeType: 'text/markdown' },
      (uri) => text(uri, 'text/markdown', `# ${guide.title}\n\n${guide.text}`),
    );
  }

  server.registerResource(
    'canvas-template',
    'neurocards://templates/canvas.html',
    { title: 'Canvas starter template', description: 'A minimal canvas that fits the sandbox rules', mimeType: 'text/html' },
    (uri) => text(uri, 'text/html', CANVAS_TEMPLATE),
  );

  server.registerResource(
    'deck',
    new ResourceTemplate('neurocards://decks/{deck_id}', {
      list: async () => {
        const decks = await listDecksForUser(actor.userId);
        return {
          resources: decks.slice(0, LIST_LIMIT).map((deck) => ({
            uri: `neurocards://decks/${deck.id}`,
            name: deck.name,
            description: `${deck.total_cards} cards, ${deck.due_count} due`,
            mimeType: 'text/markdown',
          })),
        };
      },
      complete: {
        deck_id: async (value) => {
          const decks = await listDecksForUser(actor.userId);
          const needle = value.toLowerCase();
          return decks.filter((deck) => deck.id.startsWith(value) || deck.name.toLowerCase().includes(needle)).slice(0, 20).map((deck) => deck.id);
        },
      },
    }),
    { title: 'Deck', description: 'A deck and its cards as Markdown', mimeType: 'text/markdown' },
    async (uri, { deck_id }) => {
      const deck = await owned(deck_id, 'Deck not found', (id) => getDeckDetailForUser(actor.userId, id));
      const page = await listCardsPageForUser(actor.userId, { deckId: deck.id, limit: DECK_CARD_LIMIT, offset: 0 });
      const lines = [
        `# ${deck.name}`,
        ...(deck.description ? ['', deck.description] : []),
        `\n${deck.total_cards} cards · ${deck.due_count} due · study: ${links.study(deck.id)}`,
        '',
        ...page.items.map((card, index) => `${index + 1}. **${oneLine(card.front)}** → ${oneLine(card.back)}${card.tags?.length ? ` _(${card.tags.join(', ')})_` : ''} \`${card.id}\``),
      ];
      if (page.total > page.items.length) lines.push('', `… ${page.total - page.items.length} more cards: use list_cards with offset.`);
      return text(uri, 'text/markdown', lines.join('\n'));
    },
  );

  server.registerResource(
    'mind-map',
    new ResourceTemplate('neurocards://mind-maps/{id}', {
      list: async () => {
        const maps = await listMindMaps(actor.userId, { limit: LIST_LIMIT });
        return {
          resources: maps.map((map) => ({
            uri: `neurocards://mind-maps/${map.id}`,
            name: map.title,
            description: `${map.node_count} nodes`,
            mimeType: 'text/markdown',
          })),
        };
      },
    }),
    { title: 'Mind map', description: 'A mind map outline in Markdown', mimeType: 'text/markdown' },
    async (uri, { id }) => {
      const map = await owned(id, 'Mind map not found', (mapId) => getMindMapForUser(actor.userId, mapId));
      return text(uri, 'text/markdown', map.markdown);
    },
  );

  server.registerResource(
    'canvas',
    new ResourceTemplate('neurocards://canvases/{id}', {
      list: async () => {
        const items = await listCanvases(actor.userId, { limit: LIST_LIMIT });
        return {
          resources: items.map((canvas) => ({
            uri: `neurocards://canvases/${canvas.id}`,
            name: canvas.title,
            description: canvas.description ?? `${Math.ceil(canvas.size_bytes / 1024)} KB`,
            mimeType: 'text/html',
          })),
        };
      },
    }),
    { title: 'Canvas', description: 'The HTML source of a canvas', mimeType: 'text/html' },
    async (uri, { id }) => {
      const canvas = await owned(id, 'Canvas not found', (canvasId) => getCanvasSourceForUser(actor.userId, canvasId));
      return text(uri, 'text/html', canvas.html);
    },
  );
}
