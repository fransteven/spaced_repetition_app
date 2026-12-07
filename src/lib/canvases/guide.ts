import { CANVAS_SCRIPT_HOSTS } from '@/lib/canvases/csp';
import { MAX_CANVAS_SIZE_BYTES } from '@/lib/canvases/limits';

/** Practical size target: an LLM writes the whole file as one tool argument or one reply. */
export const CANVAS_RECOMMENDED_MAX_KB = 150;

const SCRIPT_HOSTS = CANVAS_SCRIPT_HOSTS.map((host) => host.replace('https://', '')).join(', ');
const HARD_LIMIT_MB = MAX_CANVAS_SIZE_BYTES / (1024 * 1024);

/**
 * What a canvas must respect to work inside the sandbox (src/lib/canvases/csp.ts). Single source
 * for the "Copy prompt" button and the MCP tools, so both always say the same thing.
 */
export const CANVAS_RULES: readonly string[] = [
  `All CSS and JavaScript inline. External scripts only from ${SCRIPT_HOSTS}.`,
  'No fetch/XHR/WebSocket calls, no forms, no pop-ups. Data must be inside the file.',
  "localStorage is temporary (cleared on reload); don't rely on it.",
  'Works on a phone (viewport meta, touch-friendly controls) and in light and dark mode.',
  `A clear <title>. Under ${HARD_LIMIT_MB} MB (aim for under ${CANVAS_RECOMMENDED_MAX_KB} KB: load libraries from the CDNs above, no big base64 images).`,
];
