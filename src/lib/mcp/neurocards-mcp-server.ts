import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

import type { McpActor } from '@/lib/mcp/actor';
import { INSTRUCTIONS } from '@/lib/mcp/instructions';
import { buildLinks } from '@/lib/mcp/links';
import { registerPrompts } from '@/lib/mcp/prompts';
import { registerTools, type AnyTool, type ToolHooks } from '@/lib/mcp/registry';
import { registerResources } from '@/lib/mcp/resources';
import { canvasTools } from '@/lib/mcp/tools/canvases';
import { cardTools } from '@/lib/mcp/tools/cards';
import { deckTools } from '@/lib/mcp/tools/decks';
import { deletionTools } from '@/lib/mcp/tools/deletions';
import { guideTools } from '@/lib/mcp/tools/guides';
import { libraryTools } from '@/lib/mcp/tools/library';
import { reminderTools } from '@/lib/mcp/tools/reminders';
import { skillTools } from '@/lib/mcp/tools/skills';
import { studyTools } from '@/lib/mcp/tools/study';
import { mindMapTools } from '@/lib/mcp/tools/mind-maps';

/**
 * NeuroCards MCP server for one authenticated caller. Works with any MCP client that speaks
 * Streamable HTTP: Claude (claude.ai connectors, Desktop, Code), ChatGPT (developer-mode
 * connectors) and Gemini. A fresh instance is built per request (stateless).
 */

export const MCP_SERVER_INFO = { name: 'neurocards', title: 'NeuroCards', version: '2.0.0' } as const;

export const MCP_TOOLS: readonly AnyTool[] = [
  ...deckTools, ...cardTools, ...mindMapTools, ...canvasTools, ...deletionTools, ...guideTools,
  ...studyTools, ...libraryTools, ...reminderTools, ...skillTools,
];

export function buildNeuroCardsMcpServer(actor: McpActor, origin: string, hooks: ToolHooks = {}): McpServer {
  const server = new McpServer(MCP_SERVER_INFO, { instructions: INSTRUCTIONS });
  const links = buildLinks(origin);
  registerTools(server, MCP_TOOLS, { actor, links }, hooks);
  registerPrompts(server);
  registerResources(server, actor, links);
  return server;
}
