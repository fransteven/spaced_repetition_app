/**
 * What is kept of a tool call's arguments in mcp_activity: enough to recognise the call, never
 * whole documents or anything that looks like a credential.
 */

const SECRET_KEY = /token|secret|password|authorization|api[_-]?key|cookie/i;
const LONG_TEXT_KEYS = new Set(['back', 'markdown', 'description', 'text', 'rubric']);
const MAX_TEXT = 200;
const MAX_ARRAY = 20;
const MAX_DEPTH = 4;

function truncate(value: string, max = MAX_TEXT): string {
  return value.length > max ? `${value.slice(0, max)}… [${value.length} chars]` : value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function redactValue(key: string, value: unknown, depth: number): unknown {
  if (SECRET_KEY.test(key)) return '[REDACTED]';
  if (typeof value === 'string') {
    if (key === 'html') return `[html ${Math.ceil(new TextEncoder().encode(value).length / 1024)} KB]`;
    return truncate(value, LONG_TEXT_KEYS.has(key) ? MAX_TEXT : MAX_TEXT * 2);
  }
  if (Array.isArray(value)) {
    const items = value.slice(0, MAX_ARRAY).map((item) => redactValue(key, item, depth + 1));
    if (value.length > MAX_ARRAY) items.push(`… ${value.length - MAX_ARRAY} more`);
    return items;
  }
  if (isRecord(value)) {
    if (depth >= MAX_DEPTH) return '[…]';
    return redactInput(value, depth + 1);
  }
  return value;
}

export function redactInput(input: Record<string, unknown>, depth = 0): Record<string, unknown> {
  return Object.fromEntries(Object.entries(input).map(([key, value]) => [key, redactValue(key, value, depth)]));
}
