import type { InferSelectModel } from 'drizzle-orm';

import type {
  canvases,
  cardSchedules,
  cardSources,
  cards,
  decks,
  mindMaps,
  reminderPrograms,
  reminderSchedules,
  reviewLogs,
} from '@/lib/db/schema';

/**
 * Backups kept by MCP deletions (mcp_drafts.backup) so undo_delete can put every row back with
 * its original id. Stored as JSON: dates become ISO strings and are revived on restore.
 */

/** A row after a JSON round trip: Date → string, recursively. */
export type Jsonified<T> = T extends Date
  ? string
  : T extends (infer U)[]
    ? Jsonified<U>[]
    : T extends object
      ? { [K in keyof T]: Jsonified<T[K]> }
      : T;

export function toJson<T>(value: T): Jsonified<T> {
  // A JSON round trip is exactly what jsonb stores; the cast describes JSON.parse's output.
  return JSON.parse(JSON.stringify(value)) as Jsonified<T>;
}

type DeckRow = InferSelectModel<typeof decks>;
type CardRow = InferSelectModel<typeof cards>;
type ScheduleRow = InferSelectModel<typeof cardSchedules>;
type ReviewLogRow = InferSelectModel<typeof reviewLogs>;
type CardSourceRow = InferSelectModel<typeof cardSources>;
type ProgramRow = InferSelectModel<typeof reminderPrograms>;
type ProgramScheduleRow = InferSelectModel<typeof reminderSchedules>;
type CanvasRow = InferSelectModel<typeof canvases>;
type MindMapRow = InferSelectModel<typeof mindMaps>;

export interface DeletionBackup {
  version: 1;
  decks: Jsonified<DeckRow>[];
  cards: Jsonified<CardRow>[];
  card_schedules: Jsonified<ScheduleRow>[];
  review_logs: Jsonified<ReviewLogRow>[];
  card_sources: Jsonified<CardSourceRow>[];
  reminder_programs: Jsonified<ProgramRow>[];
  reminder_schedules: Jsonified<ProgramScheduleRow>[];
  /** Canvases that pointed at a deleted deck (they survive with deck_id = null). */
  relink_canvas_ids: string[];
  canvases: Jsonified<CanvasRow>[];
  mind_maps: Jsonified<MindMapRow>[];
}

export interface DeletionPreview {
  summary: string;
  effects: string[];
  undo_available: boolean;
}

export interface DeletionReceipt {
  deleted: { decks: number; cards: number; review_logs: number; canvases: number; mind_maps: number };
  undo_until: string | null;
}

export function emptyBackup(): DeletionBackup {
  return {
    version: 1,
    decks: [],
    cards: [],
    card_schedules: [],
    review_logs: [],
    card_sources: [],
    reminder_programs: [],
    reminder_schedules: [],
    relink_canvas_ids: [],
    canvases: [],
    mind_maps: [],
  };
}

const at = (value: string): Date => new Date(value);
const maybeAt = (value: string | null): Date | null => (value === null ? null : new Date(value));

export function reviveDeck(row: Jsonified<DeckRow>): DeckRow {
  return { ...row, created_at: at(row.created_at) };
}

export function reviveCard(row: Jsonified<CardRow>): CardRow {
  return { ...row, created_at: at(row.created_at), updated_at: at(row.updated_at) };
}

export function reviveSchedule(row: Jsonified<ScheduleRow>): ScheduleRow {
  return { ...row, due_date: at(row.due_date), last_review: maybeAt(row.last_review) };
}

export function reviveReviewLog(row: Jsonified<ReviewLogRow>): ReviewLogRow {
  return { ...row, reviewed_at: at(row.reviewed_at) };
}

export function reviveCardSource(row: Jsonified<CardSourceRow>): CardSourceRow {
  return { ...row, created_at: at(row.created_at) };
}

export function reviveProgram(row: Jsonified<ProgramRow>): ProgramRow {
  return { ...row, created_at: at(row.created_at) };
}

export function reviveProgramSchedule(row: Jsonified<ProgramScheduleRow>): ProgramScheduleRow {
  return { ...row, next_run_at: at(row.next_run_at), created_at: at(row.created_at) };
}

export function reviveCanvas(row: Jsonified<CanvasRow>): CanvasRow {
  return { ...row, created_at: at(row.created_at), updated_at: at(row.updated_at) };
}

export function reviveMindMap(row: Jsonified<MindMapRow>): MindMapRow {
  return { ...row, created_at: at(row.created_at), updated_at: at(row.updated_at) };
}
