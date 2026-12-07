import { z } from 'zod';

import { GUIDES, GUIDE_TOPICS } from '@/lib/mcp/guides';
import { defineTool, type AnyTool } from '@/lib/mcp/registry';

export const guideTools: AnyTool[] = [
  defineTool({
    name: 'get_guide',
    title: 'Read a guide',
    description:
      'How to write good flashcards, HTML canvases and mind maps, how FSRS scheduling works, and the usual workflows. Read the matching guide before creating content.',
    access: 'read',
    inputSchema: {
      topic: z.enum(GUIDE_TOPICS).describe('cards, canvas, mind_maps, fsrs or workflows'),
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    async handler({ topic }) {
      const guide = GUIDES[topic];
      return { summary: `# ${guide.title}\n\n${guide.text}`, data: { topic, title: guide.title, text: guide.text } };
    },
  }),
];
