import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ShapeOutput, ZodRawShapeCompat } from '@modelcontextprotocol/sdk/server/zod-compat.js';
import type { CallToolResult, ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';

import { actorCan, type McpActor, type ToolAccess } from '@/lib/mcp/actor';
import type { Links } from '@/lib/mcp/links';
import { errorResult, failureResult, okResult, type ToolOutput } from '@/lib/mcp/results';

/**
 * One registry for every NeuroCards MCP tool. Tools are plain definitions (no per-request state);
 * the caller (actor) and link builder arrive in the context at call time, and every call goes
 * through `runTool`: access check → hooks (rate limit) → handler → error mapping → hooks (activity).
 */

export interface ToolContext {
  actor: McpActor;
  links: Links;
}

export interface ToolDefinition<S extends ZodRawShapeCompat> {
  name: string;
  title: string;
  description: string;
  access: ToolAccess;
  annotations: ToolAnnotations;
  /** Flat zod shape: no unions or nullable fields (ChatGPT and Gemini need simple JSON schemas). */
  inputSchema: S;
  /** Message shown when the resource belongs to someone else. */
  notFound?: string;
  handler(args: ShapeOutput<S>, ctx: ToolContext): Promise<ToolOutput>;
}

export type AnyTool = ToolDefinition<ZodRawShapeCompat>;

export function defineTool<S extends ZodRawShapeCompat>(definition: ToolDefinition<S>): AnyTool {
  return definition;
}

export interface ToolCallRecord {
  tool: AnyTool;
  args: Record<string, unknown>;
  status: 'ok' | 'error' | 'blocked' | 'rate_limited';
  durationMs: number;
  error?: string;
}

/** Cross-cutting checks plugged in by the request handler (rate limits, activity log). */
export interface ToolHooks {
  /** Returns an error message to refuse the call, or null to let it run. */
  beforeCall?(tool: AnyTool, ctx: ToolContext): Promise<string | null>;
  afterCall?(record: ToolCallRecord, ctx: ToolContext): void;
}

export const READ_ONLY_MESSAGE =
  'This NeuroCards connection is read-only. Reconnect with write access (Settings → AI assistants) to change data.';

export async function runTool(
  tool: AnyTool,
  args: Record<string, unknown>,
  ctx: ToolContext,
  hooks: ToolHooks = {},
): Promise<CallToolResult> {
  const started = Date.now();
  const finish = (status: ToolCallRecord['status'], result: CallToolResult, error?: string): CallToolResult => {
    hooks.afterCall?.({ tool, args, status, durationMs: Date.now() - started, error }, ctx);
    return result;
  };

  if (!actorCan(ctx.actor, tool.access)) {
    return finish('blocked', errorResult(READ_ONLY_MESSAGE), 'read-only connection');
  }

  const refusal = hooks.beforeCall ? await hooks.beforeCall(tool, ctx) : null;
  if (refusal) return finish('rate_limited', errorResult(refusal), refusal);

  try {
    const output = await tool.handler(args, ctx);
    return finish('ok', okResult(output));
  } catch (error) {
    const result = failureResult(error, `[mcp ${tool.name}]`, tool.notFound ?? 'Not found');
    const message = result.content[0]?.type === 'text' ? result.content[0].text : 'error';
    return finish('error', result, message);
  }
}

export function registerTools(server: McpServer, tools: readonly AnyTool[], ctx: ToolContext, hooks: ToolHooks = {}): void {
  for (const tool of tools) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.inputSchema,
        annotations: { title: tool.title, ...tool.annotations },
      },
      async (args) => runTool(tool, args, ctx, hooks),
    );
  }
}
