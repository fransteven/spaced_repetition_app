import { READER_THEME_VALUES, READER_FONT_VALUES } from '@/lib/reader-options';
import { sql, type SQL } from 'drizzle-orm';
import { pgTable, uuid, text, integer, real, timestamp, boolean, pgEnum, primaryKey, index, uniqueIndex, vector, customType, jsonb } from 'drizzle-orm/pg-core';
import type { DeletionBackup, DeletionPreview, DeletionReceipt } from '../services/deletion-backup';
import type { AdapterAccountType } from '@auth/core/adapters';
import { EMBEDDING_DIMENSIONS } from '../rag/constants';

export const cardStateEnum = pgEnum('card_state', ['new', 'learning', 'review', 'relearning']);
export const ratingEnum    = pgEnum('rating',     ['again', 'hard', 'good', 'easy']);

export const users = pgTable('users', {
  id:            uuid('id').defaultRandom().primaryKey(),
  email:         text('email').notNull().unique(),
  name:          text('name').notNull(),
  password:      text('password'),
  emailVerified: timestamp('emailVerified', { mode: 'date' }),
  image:         text('image'),
  timezone:      text('timezone').notNull().default('America/Bogota'),
  created_at:    timestamp('created_at').defaultNow().notNull(),
});

// Required by @auth/drizzle-adapter for Google OAuth
export const accounts = pgTable('accounts', {
  userId:            uuid('userId').notNull().references(() => users.id, { onDelete: 'cascade' }),
  type:              text('type').$type<AdapterAccountType>().notNull(),
  provider:          text('provider').notNull(),
  providerAccountId: text('providerAccountId').notNull(),
  refresh_token:     text('refresh_token'),
  access_token:      text('access_token'),
  expires_at:        integer('expires_at'),
  token_type:        text('token_type'),
  scope:             text('scope'),
  id_token:          text('id_token'),
  session_state:     text('session_state'),
}, (account) => [
  primaryKey({ columns: [account.provider, account.providerAccountId] }),
]);

export const decks = pgTable('decks', {
  id:          uuid('id').defaultRandom().primaryKey(),
  user_id:     uuid('user_id').references(() => users.id, { onDelete: 'cascade' }).notNull(),
  name:        text('name').notNull(),
  description: text('description'),
  subject:     text('subject').notNull().default('Custom'),
  created_at:  timestamp('created_at').defaultNow().notNull(),
});

export const cards = pgTable('cards', {
  id:          uuid('id').defaultRandom().primaryKey(),
  deck_id:     uuid('deck_id').references(() => decks.id, { onDelete: 'cascade' }).notNull(),
  front:       text('front').notNull(),        // question text
  back:        text('back').notNull(),         // answer text
  image_url_1: text('image_url_1'),            // Cloudinary URL (optional)
  image_url_2: text('image_url_2'),            // Cloudinary URL (optional)
  tags:        text('tags').array().default([]),
  created_at:  timestamp('created_at').defaultNow().notNull(),
  updated_at:  timestamp('updated_at').defaultNow().notNull(),
});

// FSRS state — one row per (card, user) pair
export const cardSchedules = pgTable('card_schedules', {
  id:             uuid('id').defaultRandom().primaryKey(),
  card_id:        uuid('card_id').references(() => cards.id, { onDelete: 'cascade' }).notNull(),
  user_id:        uuid('user_id').references(() => users.id, { onDelete: 'cascade' }).notNull(),
  stability:      real('stability').notNull().default(0),   // S — memory strength in days
  difficulty:     real('difficulty').notNull().default(5),  // D — 1-10
  state:          cardStateEnum('state').notNull().default('new'),
  reps:           integer('reps').notNull().default(0),
  lapses:         integer('lapses').notNull().default(0),
  elapsed_days:   integer('elapsed_days').notNull().default(0),
  scheduled_days: integer('scheduled_days').notNull().default(0),
  due_date:       timestamp('due_date').defaultNow().notNull(),
  last_review:    timestamp('last_review'),
});

// Immutable audit trail — never update or delete rows here
export const reviewLogs = pgTable('review_logs', {
  id:             uuid('id').defaultRandom().primaryKey(),
  card_id:        uuid('card_id').references(() => cards.id, { onDelete: 'cascade' }).notNull(),
  user_id:        uuid('user_id').references(() => users.id, { onDelete: 'cascade' }).notNull(),
  rating:         ratingEnum('rating').notNull(),
  scheduled_days: integer('scheduled_days').notNull(),
  elapsed_days:   integer('elapsed_days').notNull(),
  reviewed_at:    timestamp('reviewed_at').defaultNow().notNull(),
  // Client-generated id of an offline review (dedupes retried syncs); null for online reviews.
  client_review_id: uuid('client_review_id').unique(),
});

// A voice attempt is the idempotency boundary for an automatic review.
// Audio is never stored; transcripts are cleared after 30 days.
export const voiceExamAttempts = pgTable('voice_exam_attempts', {
  id:                   uuid('id').defaultRandom().primaryKey(),
  user_id:              uuid('user_id').references(() => users.id, { onDelete: 'cascade' }).notNull(),
  card_id:              uuid('card_id').references(() => cards.id, { onDelete: 'cascade' }).notNull(),
  card_updated_at:      timestamp('card_updated_at').notNull(),
  schedule_reps:        integer('schedule_reps').notNull(),
  schedule_last_review: timestamp('schedule_last_review'),
  ticket_hash:          text('ticket_hash').unique(),
  ticket_expires_at:    timestamp('ticket_expires_at').notNull(),
  expires_at:           timestamp('expires_at').notNull(),
  status:               text('status').notNull().default('created'),
  transcript:           text('transcript'),
  rating:               ratingEnum('rating'),
  feedback:             text('feedback'),
  skill_used:           text('skill_used'),
  review_log_id:        uuid('review_log_id').references(() => reviewLogs.id).unique(),
  scheduled_days:       integer('scheduled_days'),
  due_date:             timestamp('due_date'),
  live_model:           text('live_model').notNull().default('gemini-3.8-live'),
  grading_model:        text('grading_model').notNull().default('gemini-3.8-flash'),
  created_at:           timestamp('created_at').defaultNow().notNull(),
  completed_at:         timestamp('completed_at'),
}, (table) => [
  index('voice_attempts_user_status_idx').on(table.user_id, table.status),
  index('voice_attempts_created_idx').on(table.created_at),
]);

// User-defined exam skills — used by the LLM examiner to focus study
// exercises on a specific topic (e.g. "English vocabulary", "Anatomy").
export const studySkills = pgTable('study_skills', {
  id:         uuid('id').defaultRandom().primaryKey(),
  user_id:    uuid('user_id').references(() => users.id, { onDelete: 'cascade' }).notNull(),
  name:       text('name').notNull(),
  topic:      text('topic').notNull(),
  rubric:     text('rubric').notNull(),
  created_at: timestamp('created_at').defaultNow().notNull(),
});

export const reminderPrograms = pgTable('reminder_programs', {
  id:           uuid('id').defaultRandom().primaryKey(),
  user_id:      uuid('user_id').references(() => users.id, { onDelete: 'cascade' }).notNull(),
  deck_id:      uuid('deck_id').references(() => decks.id, { onDelete: 'cascade' }).notNull(),
  name:         text('name').notNull(),
  active:       boolean('active').notNull().default(true),
  enable_email: boolean('enable_email').notNull().default(true),
  created_at:   timestamp('created_at').defaultNow().notNull(),
});

// Cadence clock — one row per (program, bucket). Bucket membership is NOT
// stored here; it is recomputed with computeBuckets() on every send.
export const reminderSchedules = pgTable('reminder_schedules', {
  id:            uuid('id').defaultRandom().primaryKey(),
  program_id:    uuid('program_id').references(() => reminderPrograms.id, { onDelete: 'cascade' }).notNull(),
  bucket:        text('bucket').notNull(),        // 'struggling' | 'intermediate' | 'mastered'
  interval_days: integer('interval_days').notNull(),
  next_run_at:   timestamp('next_run_at').notNull(),
  created_at:    timestamp('created_at').defaultNow().notNull(),
});

// Digest audit trail + idempotency guard (one digest per user per day).
export const reminderDeliveries = pgTable('reminder_deliveries', {
  id:          uuid('id').defaultRandom().primaryKey(),
  user_id:     uuid('user_id').references(() => users.id, { onDelete: 'cascade' }).notNull(),
  digest_date: text('digest_date').notNull(),     // 'YYYY-MM-DD' (UTC)
  sent_to:     text('sent_to').notNull(),
  item_count:  integer('item_count').notNull(),
  dedupe_key:  text('dedupe_key').unique().notNull(),
  status:      text('status').notNull(),          // 'sent' | 'failed' | 'empty'
  error:       text('error'),
  created_at:  timestamp('created_at').defaultNow().notNull(),
});

// ── Reader (EPUB) ────────────────────────────────────────────────────────────

export const bookStatusEnum     = pgEnum('book_status',     ['processing', 'ready', 'failed']);
export const bookIndexStatusEnum = pgEnum('book_index_status', ['pending', 'indexing', 'ready', 'failed']);
export const highlightColorEnum = pgEnum('highlight_color', ['yellow', 'green', 'blue', 'pink']);
export const readerThemeEnum    = pgEnum('reader_theme',    READER_THEME_VALUES);
export const readerFontEnum     = pgEnum('reader_font',     READER_FONT_VALUES);

// One uploaded EPUB. The original file lives in Vercel Blob (private);
// its plain-text version lives in book_sections.
export const books = pgTable('books', {
  id:             uuid('id').defaultRandom().primaryKey(),
  user_id:        uuid('user_id').references(() => users.id, { onDelete: 'cascade' }).notNull(),
  title:          text('title').notNull(),
  author:         text('author'),
  language:       text('language'),                 // dc:language (BCP-47)
  blob_pathname:  text('blob_pathname').notNull().unique(),
  cover_pathname: text('cover_pathname'),
  file_size:      integer('file_size').notNull(),
  status:         bookStatusEnum('status').notNull().default('processing'),
  error:          text('error'),                    // user-safe message only
  locations_json: text('locations_json'),           // cached epub.js locations
  last_cfi:       text('last_cfi'),
  progress:       real('progress').notNull().default(0), // 0..1
  last_read_at:   timestamp('last_read_at'),
  translate_from: text('translate_from'),           // last translation pair; null = auto-detect
  translate_to:   text('translate_to'),
  index_status:   bookIndexStatusEnum('index_status').notNull().default('pending'), // RAG embeddings
  index_fingerprint: text('index_fingerprint'),     // provider:model:dims:chunker of the current index
  created_at:     timestamp('created_at').defaultNow().notNull(),
  updated_at:     timestamp('updated_at').defaultNow().notNull(),
}, (table) => [
  index('books_user_idx').on(table.user_id, table.last_read_at),
]);

// Plain-text version of a book — one row per spine item.
export const bookSections = pgTable('book_sections', {
  id:          uuid('id').defaultRandom().primaryKey(),
  book_id:     uuid('book_id').references(() => books.id, { onDelete: 'cascade' }).notNull(),
  spine_index: integer('spine_index').notNull(),
  href:        text('href').notNull(),
  title:       text('title'),
  text:        text('text').notNull(),
}, (table) => [
  uniqueIndex('book_sections_book_spine_idx').on(table.book_id, table.spine_index),
]);

// Postgres full-text vector (lexical half of the hybrid search). Read-only: always a generated column.
const tsvector = customType<{ data: string }>({ dataType: () => 'tsvector' });

// Retrieval unit for "Ask the book": a few paragraphs of one section plus their
// embedding. Written by the srs-llm-api service (through the internal API); the
// fingerprint of the model that produced them is kept in books.index_fingerprint.
export const bookChunks = pgTable('book_chunks', {
  id:          uuid('id').defaultRandom().primaryKey(),
  book_id:     uuid('book_id').references(() => books.id, { onDelete: 'cascade' }).notNull(),
  section_id:  uuid('section_id').references(() => bookSections.id, { onDelete: 'cascade' }).notNull(),
  spine_index: integer('spine_index').notNull(),     // copy of book_sections.spine_index for filtering
  chunk_index: integer('chunk_index').notNull(),     // order inside the section
  text:        text('text').notNull(),
  heading:     text('heading'),                       // subsection the passage belongs to (chunker heuristic)
  context:     text('context'),                       // 1-2 sentences situating it in the section (contextual retrieval)
  embedding:   vector('embedding', { dimensions: EMBEDDING_DIMENSIONS }).notNull(),
  // 'simple' config: books are English or Spanish, and the lexical side exists for exact terms and names.
  search_tsv:  tsvector('search_tsv').generatedAlwaysAs(
    (): SQL => sql`to_tsvector('simple', coalesce(${bookChunks.heading}, '') || ' ' || coalesce(${bookChunks.context}, '') || ' ' || ${bookChunks.text})`
  ),
}, (table) => [
  // Exact search over one book's chunks (a few thousand at most). No global
  // HNSW index: it would filter by book after the ANN search and miss results.
  // The unique key makes chunk uploads idempotent and also serves (book, spine) lookups.
  uniqueIndex('book_chunks_book_spine_chunk_idx').on(table.book_id, table.spine_index, table.chunk_index),
  index('book_chunks_search_tsv_idx').using('gin', table.search_tsv),
]);

// One row per paid LLM call a user triggers (ask / translate / suggest). Counted per UTC day
// to cap spend; see src/lib/services/llm-usage-service.ts.
export const LLM_USAGE_KINDS = ['ask', 'translate', 'suggest'] as const;
export type LlmUsageKind = (typeof LLM_USAGE_KINDS)[number];

export const llmUsage = pgTable('llm_usage', {
  id:         uuid('id').defaultRandom().primaryKey(),
  user_id:    uuid('user_id').references(() => users.id, { onDelete: 'cascade' }).notNull(),
  kind:       text('kind', { enum: LLM_USAGE_KINDS }).notNull(),
  created_at: timestamp('created_at').defaultNow().notNull(),
}, (table) => [
  index('llm_usage_user_kind_idx').on(table.user_id, table.kind, table.created_at),
]);

// A highlight with an optional note. A note always hangs off a text range.
export const bookAnnotations = pgTable('book_annotations', {
  id:            uuid('id').defaultRandom().primaryKey(),
  book_id:       uuid('book_id').references(() => books.id, { onDelete: 'cascade' }).notNull(),
  user_id:       uuid('user_id').references(() => users.id, { onDelete: 'cascade' }).notNull(),
  cfi_range:     text('cfi_range').notNull(),        // EPUB CFI — stable anchor
  quote:         text('quote').notNull(),
  chapter_label: text('chapter_label'),
  color:         highlightColorEnum('color').notNull().default('yellow'),
  note:          text('note'),
  created_at:    timestamp('created_at').defaultNow().notNull(),
  updated_at:    timestamp('updated_at').defaultNow().notNull(),
}, (table) => [
  index('book_annotations_book_idx').on(table.book_id),
]);

// A page the reader marked to come back to ("bookmark"), anchored by the CFI of the page start.
export const bookBookmarks = pgTable('book_bookmarks', {
  id:            uuid('id').defaultRandom().primaryKey(),
  book_id:       uuid('book_id').references(() => books.id, { onDelete: 'cascade' }).notNull(),
  user_id:       uuid('user_id').references(() => users.id, { onDelete: 'cascade' }).notNull(),
  cfi:           text('cfi').notNull(),
  chapter_label: text('chapter_label'),
  excerpt:       text('excerpt'),                   // opening words of the page, to recognise it in the list
  progress:      real('progress').notNull().default(0), // 0..1 at the time it was added
  created_at:    timestamp('created_at').defaultNow().notNull(),
}, (table) => [
  uniqueIndex('book_bookmarks_book_cfi_idx').on(table.book_id, table.cfi),
]);

// Where a card came from. Keeps its own copy of the anchor so the link
// survives deleting the highlight; removing the book drops the link only.
export const cardSources = pgTable('card_sources', {
  card_id:       uuid('card_id').references(() => cards.id, { onDelete: 'cascade' }).primaryKey(),
  user_id:       uuid('user_id').references(() => users.id, { onDelete: 'cascade' }).notNull(),
  book_id:       uuid('book_id').references(() => books.id, { onDelete: 'cascade' }).notNull(),
  annotation_id: uuid('annotation_id').references(() => bookAnnotations.id, { onDelete: 'set null' }),
  cfi_range:     text('cfi_range').notNull(),
  created_at:    timestamp('created_at').defaultNow().notNull(),
}, (table) => [
  index('card_sources_book_idx').on(table.book_id),
  index('card_sources_annotation_idx').on(table.annotation_id),
]);

// Translation cache shared by all users. key = sha256(from, to, text).
export const translationCache = pgTable('translation_cache', {
  key:           text('key').primaryKey(),
  source_lang:   text('source_lang').notNull(),     // detected or requested
  target_lang:   text('target_lang').notNull(),
  translation:   text('translation').notNull(),
  created_at:    timestamp('created_at').defaultNow().notNull(),
});

// Per-user reading preferences, synced across devices.
export const readerPreferences = pgTable('reader_preferences', {
  user_id:     uuid('user_id').references(() => users.id, { onDelete: 'cascade' }).primaryKey(),
  font_scale:  real('font_scale').notNull().default(1),       // 0.8 – 1.6
  font_family: readerFontEnum('font_family').notNull().default('book'),
  line_height: real('line_height').notNull().default(1.55),
  justify:     boolean('justify').notNull().default(false),
  two_pages:   boolean('two_pages').notNull().default(false), // side-by-side spread on wide screens; one column by default
  theme:       readerThemeEnum('theme').notNull().default('sepia'),
  updated_at:  timestamp('updated_at').defaultNow().notNull(),
});

// A mind map ("mental model") of one topic. The Markdown outline is the source of truth;
// the tree is parsed from it on render (src/lib/mind-maps/parse-markdown.ts).
export const MIND_MAP_SOURCES = ['app', 'mcp'] as const;
export type MindMapSource = (typeof MIND_MAP_SOURCES)[number];

export const mindMaps = pgTable('mind_maps', {
  id:         uuid('id').defaultRandom().primaryKey(),
  user_id:    uuid('user_id').references(() => users.id, { onDelete: 'cascade' }).notNull(),
  title:      text('title').notNull(),
  markdown:   text('markdown').notNull(),
  node_count: integer('node_count').notNull().default(1),   // cached for the list view
  source:     text('source', { enum: MIND_MAP_SOURCES }).notNull().default('app'), // 'mcp' = created by an AI assistant
  created_at: timestamp('created_at').defaultNow().notNull(),
  updated_at: timestamp('updated_at').defaultNow().notNull(),
}, (table) => [
  index('mind_maps_user_updated_idx').on(table.user_id, table.updated_at),
]);

// Personal access tokens for the MCP endpoint (/api/mcp). Only the sha256 of the
// token is stored; the plaintext is shown once when it is created.
export const apiTokens = pgTable('api_tokens', {
  id:           uuid('id').defaultRandom().primaryKey(),
  user_id:      uuid('user_id').references(() => users.id, { onDelete: 'cascade' }).notNull(),
  name:         text('name').notNull(),
  token_hash:   text('token_hash').notNull().unique(),
  token_prefix: text('token_prefix').notNull(),   // first characters, to recognise it in the list
  last_used_at: timestamp('last_used_at'),
  // What the token may do over MCP ('mcp:read' | 'mcp:write'). Older tokens keep full access.
  scopes:       text('scopes').array().notNull().default(sql`'{mcp:read,mcp:write}'::text[]`),
  expires_at:   timestamp('expires_at'),
  created_at:   timestamp('created_at').defaultNow().notNull(),
}, (table) => [
  index('api_tokens_user_idx').on(table.user_id),
]);

// A self-contained HTML explainer ("canvas") made by an LLM. The HTML is stored as-is (never
// sanitised: that would break its scripts) and is only served by /api/canvases/[id]/raw inside an
// opaque-origin sandbox (src/lib/canvases/csp.ts). Plan: docs/plans/canvas-html.md.
export const CANVAS_SOURCES = ['upload', 'mcp'] as const;
export type CanvasSource = (typeof CANVAS_SOURCES)[number];

export const canvases = pgTable('canvases', {
  id:          uuid('id').defaultRandom().primaryKey(),
  user_id:     uuid('user_id').references(() => users.id, { onDelete: 'cascade' }).notNull(),
  deck_id:     uuid('deck_id').references(() => decks.id, { onDelete: 'set null' }),
  title:       text('title').notNull(),
  description: text('description'),
  html:        text('html').notNull(),
  size_bytes:  integer('size_bytes').notNull(),     // UTF-8 bytes of html, for the per-user quota
  source:      text('source', { enum: CANVAS_SOURCES }).notNull().default('upload'), // 'mcp' = created by an AI assistant
  created_at:  timestamp('created_at').defaultNow().notNull(),
  updated_at:  timestamp('updated_at').defaultNow().notNull(),
}, (table) => [
  index('canvases_user_updated_idx').on(table.user_id, table.updated_at),
  index('canvases_deck_idx').on(table.deck_id),
]);

// Two-step deletions requested by AI assistants over MCP: prepare_delete_* writes a "ready" draft with a
// preview and the values the assistant must echo back; commit_delete claims it atomically, deletes and keeps a
// backup so undo_delete can restore the rows for 7 days. Plan: docs/plans/mcp-v2.md (F3).
export const MCP_DRAFT_KINDS = ['delete_cards', 'delete_deck', 'delete_canvas', 'delete_mind_map'] as const;
export type McpDraftKind = (typeof MCP_DRAFT_KINDS)[number];
export const MCP_DRAFT_STATUSES = ['ready', 'committing', 'committed', 'cancelled', 'expired', 'stale', 'failed', 'undone'] as const;
export type McpDraftStatus = (typeof MCP_DRAFT_STATUSES)[number];

export const mcpDrafts = pgTable('mcp_drafts', {
  id:             uuid('id').defaultRandom().primaryKey(),
  user_id:        uuid('user_id').references(() => users.id, { onDelete: 'cascade' }).notNull(),
  credential_id:  text('credential_id').notNull(),          // 'token:<id>' | 'oauth:<grant id>'
  client_name:    text('client_name').notNull(),
  kind:           text('kind', { enum: MCP_DRAFT_KINDS }).notNull(),
  status:         text('status', { enum: MCP_DRAFT_STATUSES }).notNull().default('ready'),
  target_ids:     text('target_ids').array().notNull(),     // text: a few legacy card ids are not RFC 9562
  preview:        jsonb('preview').$type<DeletionPreview>().notNull(),
  expected_name:  text('expected_name').notNull(),
  expected_count: integer('expected_count').notNull(),
  fingerprint:    text('fingerprint').notNull(),            // state of the target when prepared
  backup:         jsonb('backup').$type<DeletionBackup>(),  // null when too big, after undo or after 7 days
  backup_bytes:   integer('backup_bytes'),
  receipt:        jsonb('receipt').$type<DeletionReceipt>(),
  error:          text('error'),
  expires_at:     timestamp('expires_at').notNull(),
  committed_at:   timestamp('committed_at'),
  undo_until:     timestamp('undo_until'),
  undone_at:      timestamp('undone_at'),
  created_at:     timestamp('created_at').defaultNow().notNull(),
  updated_at:     timestamp('updated_at').defaultNow().notNull(),
}, (table) => [
  index('mcp_drafts_user_status_idx').on(table.user_id, table.status, table.created_at),
  index('mcp_drafts_status_expiry_idx').on(table.status, table.expires_at),
]);

// One row per MCP tool call: shown in Settings → AI assistants ("Recent activity") and used for the
// per-credential write rate limit (serverless: no in-memory counters). Inputs are redacted before storage.
export const MCP_ACTIVITY_STATUSES = ['ok', 'error', 'blocked', 'rate_limited'] as const;
export type McpActivityStatus = (typeof MCP_ACTIVITY_STATUSES)[number];

export const mcpActivity = pgTable('mcp_activity', {
  id:             uuid('id').defaultRandom().primaryKey(),
  user_id:        uuid('user_id').references(() => users.id, { onDelete: 'cascade' }).notNull(),
  credential_id:  text('credential_id').notNull(),
  client_name:    text('client_name').notNull(),
  tool:           text('tool').notNull(),
  is_write:       boolean('is_write').notNull(),
  status:         text('status', { enum: MCP_ACTIVITY_STATUSES }).notNull(),
  duration_ms:    integer('duration_ms').notNull(),
  input_redacted: jsonb('input_redacted').$type<Record<string, unknown>>(),
  error:          text('error'),
  created_at:     timestamp('created_at').defaultNow().notNull(),
}, (table) => [
  index('mcp_activity_credential_idx').on(table.credential_id, table.created_at),
  index('mcp_activity_user_idx').on(table.user_id, table.created_at),
]);

// OAuth 2.1 for the MCP endpoint (plan F6): ChatGPT, claude.ai, Claude Code and Gemini CLI connect by
// pasting the URL. Public clients only (PKCE S256, no secrets). Only hashes of codes and tokens are stored.
export const oauthClients = pgTable('oauth_clients', {
  id:              uuid('id').defaultRandom().primaryKey(),
  client_id:       text('client_id').notNull().unique(),        // 'ncc_…'
  client_name:     text('client_name').notNull(),
  redirect_uris:   text('redirect_uris').array().notNull(),
  scope:           text('scope').notNull(),
  registered_ip:   text('registered_ip'),                       // sha256 of the IP, for the registration rate limit
  created_at:      timestamp('created_at').defaultNow().notNull(),
  disabled_at:     timestamp('disabled_at'),
}, (table) => [
  index('oauth_clients_ip_idx').on(table.registered_ip, table.created_at),
]);

// One "connected app" per (user, client): what the user approved on the consent screen.
export const oauthGrants = pgTable('oauth_grants', {
  id:           uuid('id').defaultRandom().primaryKey(),
  user_id:      uuid('user_id').references(() => users.id, { onDelete: 'cascade' }).notNull(),
  client_id:    text('client_id').references(() => oauthClients.client_id, { onDelete: 'cascade' }).notNull(),
  scopes:       text('scopes').array().notNull(),
  created_at:   timestamp('created_at').defaultNow().notNull(),
  updated_at:   timestamp('updated_at').defaultNow().notNull(),
  last_used_at: timestamp('last_used_at'),
  revoked_at:   timestamp('revoked_at'),
}, (table) => [
  index('oauth_grants_user_idx').on(table.user_id, table.client_id),
]);

export const oauthCodes = pgTable('oauth_codes', {
  code_hash:      text('code_hash').primaryKey(),
  grant_id:       uuid('grant_id').references(() => oauthGrants.id, { onDelete: 'cascade' }).notNull(),
  client_id:      text('client_id').notNull(),
  redirect_uri:   text('redirect_uri').notNull(),
  code_challenge: text('code_challenge').notNull(),
  scopes:         text('scopes').array().notNull(),
  resource:       text('resource'),
  expires_at:     timestamp('expires_at').notNull(),
  consumed_at:    timestamp('consumed_at'),
  created_at:     timestamp('created_at').defaultNow().notNull(),
});

export const OAUTH_TOKEN_KINDS = ['access', 'refresh'] as const;

export const oauthTokens = pgTable('oauth_tokens', {
  id:          uuid('id').defaultRandom().primaryKey(),
  grant_id:    uuid('grant_id').references(() => oauthGrants.id, { onDelete: 'cascade' }).notNull(),
  kind:        text('kind', { enum: OAUTH_TOKEN_KINDS }).notNull(),
  token_hash:  text('token_hash').notNull().unique(),
  scopes:      text('scopes').array().notNull(),
  expires_at:  timestamp('expires_at').notNull(),
  revoked_at:  timestamp('revoked_at'),
  replaced_by: uuid('replaced_by'),                              // refresh rotation: the refresh token that replaced it
  created_at:  timestamp('created_at').defaultNow().notNull(),
}, (table) => [
  index('oauth_tokens_grant_idx').on(table.grant_id, table.kind),
  index('oauth_tokens_expiry_idx').on(table.expires_at),
]);
