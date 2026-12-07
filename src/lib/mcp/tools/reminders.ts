import { z } from 'zod';

import { defineTool, type AnyTool } from '@/lib/mcp/registry';
import { createProgramForUser, listProgramsForUser, toggleProgramActive, type ReminderProgramItem } from '@/lib/services/reminder-service';
import { DbIdSchema } from '@/lib/validations';

function describeProgram(program: ReminderProgramItem): Record<string, unknown> {
  return {
    id: program.id,
    name: program.name,
    deck_id: program.deck_id,
    deck_name: program.deck_name,
    active: program.active,
    buckets: program.buckets.map((bucket) => ({ name: bucket.name, cards: bucket.cards, every_days: bucket.intervalDays, next: bucket.next_date_label })),
  };
}

export const reminderTools: AnyTool[] = [
  defineTool({
    name: 'list_reminder_programs',
    title: 'List reminder programs',
    description: 'Email reminder programs: which decks send a daily review digest, and their struggling / intermediate / mastered buckets.',
    access: 'read',
    inputSchema: {},
    annotations: { readOnlyHint: true, openWorldHint: false },
    async handler(_args, { actor }) {
      const programs = await listProgramsForUser(actor.userId);
      return {
        summary:
          programs.length === 0
            ? 'No reminder programs.'
            : programs.map((program) => `- ${program.name} (${program.deck_name}) — ${program.active ? 'active' : 'paused'} — id ${program.id}`).join('\n'),
        data: { programs: programs.map(describeProgram) },
      };
    },
  }),

  defineTool({
    name: 'create_reminder_program',
    title: 'Create reminder program',
    description: 'Start email review reminders for a deck. Intervals follow the app (struggling every 2 days, intermediate 10, mastered 45).',
    access: 'write',
    notFound: 'Deck not found',
    inputSchema: {
      deck_id: DbIdSchema.describe('Deck id'),
      name: z.string().trim().min(1).max(100).describe('Program name, e.g. "AWS exam prep"'),
      enable_email: z.boolean().optional().describe('Send the daily email digest (default true)'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    async handler({ deck_id, name, enable_email }, { actor, links }) {
      const program = await createProgramForUser(actor.userId, { deck_id, name, enable_email: enable_email ?? true });
      return {
        summary: `Created reminder program "${program.name}" for ${program.deck_name}. Manage it: ${links.origin}/reminders`,
        data: describeProgram(program),
      };
    },
  }),

  defineTool({
    name: 'set_reminder_active',
    title: 'Pause or resume reminders',
    description: 'Pause or resume a reminder program.',
    access: 'write',
    notFound: 'Reminder program not found',
    inputSchema: {
      program_id: DbIdSchema.describe('Program id from list_reminder_programs'),
      active: z.boolean().describe('true to resume, false to pause'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async handler({ program_id, active }, { actor }) {
      const program = await toggleProgramActive(actor.userId, program_id, active);
      return { summary: `"${program.name}" is now ${program.active ? 'active' : 'paused'}.`, data: describeProgram(program) };
    },
  }),
];
