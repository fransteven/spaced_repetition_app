import { and, count, desc, eq, gt, inArray, lt } from 'drizzle-orm';

import { db } from '@/lib/db';
import { mcpActivity, type McpActivityStatus } from '@/lib/db/schema';

export const WRITE_LIMIT_PER_MINUTE = 60;
const ACTIVITY_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;

export interface ActivityEntry {
  userId: string;
  credentialId: string;
  clientName: string;
  tool: string;
  isWrite: boolean;
  status: McpActivityStatus;
  durationMs: number;
  input: Record<string, unknown> | null;
  error?: string;
}

export async function recordActivity(entry: ActivityEntry): Promise<void> {
  await db.insert(mcpActivity).values({
    user_id: entry.userId,
    credential_id: entry.credentialId,
    client_name: entry.clientName.slice(0, 100),
    tool: entry.tool,
    is_write: entry.isWrite,
    status: entry.status,
    duration_ms: entry.durationMs,
    input_redacted: entry.input,
    error: entry.error?.slice(0, 500) ?? null,
  });
}

/** Write calls that actually ran (ok or error) in the last minute for one credential. */
export async function countRecentWrites(credentialId: string, windowMs = 60_000): Promise<number> {
  const [row] = await db
    .select({ total: count() })
    .from(mcpActivity)
    .where(and(
      eq(mcpActivity.credential_id, credentialId),
      eq(mcpActivity.is_write, true),
      inArray(mcpActivity.status, ['ok', 'error']),
      gt(mcpActivity.created_at, new Date(Date.now() - windowMs)),
    ));
  return row?.total ?? 0;
}

export interface ActivityItem {
  id: string;
  tool: string;
  status: McpActivityStatus;
  client_name: string;
  is_write: boolean;
  error: string | null;
  created_at: Date;
}

export async function listRecentActivity(userId: string, limit = 30): Promise<ActivityItem[]> {
  return db
    .select({
      id: mcpActivity.id,
      tool: mcpActivity.tool,
      status: mcpActivity.status,
      client_name: mcpActivity.client_name,
      is_write: mcpActivity.is_write,
      error: mcpActivity.error,
      created_at: mcpActivity.created_at,
    })
    .from(mcpActivity)
    .where(eq(mcpActivity.user_id, userId))
    .orderBy(desc(mcpActivity.created_at))
    .limit(limit);
}

export async function purgeOldActivity(now = new Date()): Promise<number> {
  const deleted = await db
    .delete(mcpActivity)
    .where(lt(mcpActivity.created_at, new Date(now.getTime() - ACTIVITY_RETENTION_MS)))
    .returning({ id: mcpActivity.id });
  return deleted.length;
}
