import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

import { ServiceError } from '@/lib/services/service-error';

/**
 * What a tool handler returns: a short text summary the model reads, plus the same facts as
 * structured data. Business outcomes that are not failures (e.g. `confirmation_required`) carry a
 * `status` in `data` and are NOT errors; only thrown errors become `isError: true`.
 */
export interface ToolOutput {
  summary: string;
  data: Record<string, unknown>;
}

export const GENERIC_FAILURE = 'Something went wrong on NeuroCards. Try again.';

export function textContent(value: string): CallToolResult['content'][number] {
  return { type: 'text', text: value };
}

export function okResult(output: ToolOutput): CallToolResult {
  return { content: [textContent(output.summary)], structuredContent: output.data };
}

export function errorResult(message: string): CallToolResult {
  return { isError: true, content: [textContent(message)] };
}

/**
 * Maps a thrown error to a tool error. Ownership failures read like a missing resource, so ids
 * never confirm that another user's data exists. Unknown errors are logged, never echoed.
 */
export function failureResult(error: unknown, context: string, notFound: string): CallToolResult {
  if (error instanceof ServiceError) {
    return errorResult(error.code === 'FORBIDDEN' ? notFound : error.message);
  }
  console.error(context, error);
  return errorResult(GENERIC_FAILURE);
}

/** Trims long text for list views so tool results stay small. */
export function preview(value: string, max = 160): string {
  const flat = value.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}
