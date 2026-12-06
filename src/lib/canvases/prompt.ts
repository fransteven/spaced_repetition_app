import { CANVAS_RULES } from '@/lib/canvases/guide';

/** Instructions to paste into any LLM so the canvas it returns works inside NeuroCards. */
export const CANVAS_PROMPT = `Explain the idea below as an interactive visual canvas.

Return ONE self-contained HTML file and nothing else:
${CANVAS_RULES.map((rule) => `- ${rule}`).join('\n')}

Idea: `;
