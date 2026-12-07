import { after } from 'next/server';

import { redactInput } from '@/lib/mcp/redact';
import type { ToolHooks } from '@/lib/mcp/registry';
import { WRITE_LIMIT_PER_MINUTE, countRecentWrites, recordActivity } from '@/lib/services/mcp-activity-service';

/** Runs after the response is sent when inside a request; otherwise (tests, scripts) right away. */
function later(task: () => Promise<void>): void {
  const run = () => task().catch((error: unknown) => console.error('[mcp activity]', error));
  try {
    after(run);
  } catch {
    void run();
  }
}

/** Rate limit for writes + activity log, both per credential and backed by the database. */
export function activityHooks(): ToolHooks {
  return {
    async beforeCall(tool, { actor }) {
      if (tool.access !== 'write') return null;
      const recent = await countRecentWrites(actor.credentialId);
      return recent >= WRITE_LIMIT_PER_MINUTE
        ? `Too many changes in a short time (limit ${WRITE_LIMIT_PER_MINUTE} per minute). Wait a minute and try again.`
        : null;
    },
    afterCall(record, { actor }) {
      later(() =>
        recordActivity({
          userId: actor.userId,
          credentialId: actor.credentialId,
          clientName: actor.clientName,
          tool: record.tool.name,
          isWrite: record.tool.access === 'write',
          status: record.status,
          durationMs: record.durationMs,
          input: redactInput(record.args),
          error: record.error,
        }),
      );
    },
  };
}
