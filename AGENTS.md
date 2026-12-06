# AGENTS.md — NeuroCards SRS App
> Read this file in full before writing any code. Rules marked NEVER/ALWAYS/MUST are non-negotiable.
> Full reference: `SRS_Agent_Build_Guide.docx` (project root).

---

## 1. Project Overview

A web-based **spaced repetition flashcard app** (Anki-style). Users create decks, add cards (question + answer + up to 2 images), and study via the **FSRS 4.5 algorithm**. The system schedules automated review reminders as a daily email digest (Nodemailer over SMTP, scheduled by an Inngest cron).

### Two repos — never merge them

| Repo | Purpose |
|---|---|
| `srs-app/` | Next.js 16 · App Router · API Routes · FSRS engine · reminder scheduler |
| `srs-llm-api/` | Separate FastAPI repo · Gemini Live voice gateway · LangGraph RAG, translation and card suggestions (OpenAI). **Never connects to the database** (see §6.5) |

---

## 2. Stack

```
Frontend : Next.js 16 (App Router) · TypeScript · TailwindCSS · shadcn/ui
Database : NeonDB (PostgreSQL serverless) · Drizzle ORM
Auth     : NextAuth v5 (next-auth@beta) · @auth/drizzle-adapter
Images   : Cloudinary (server-only)
Reminders: Nodemailer (SMTP) · Inngest (cron)
LLM layer: OpenAI via srs-llm-api (LangGraph RAG, translation, card suggestions) · Gemini (exam, voice grading, Gemini Live gateway)
Deploy   : Vercel (Next.js) · Railway or Render (FastAPI)
```

---

## 3. Repository Structure

```
srs-app/
├── src/
│   ├── app/
│   │   ├── (auth)/                   ← Route group: login, register
│   │   │   ├── login/page.tsx
│   │   │   └── register/page.tsx
│   │   ├── (dashboard)/              ← Route group: authenticated pages
│   │   │   ├── layout.tsx            ← Shared sidebar + nav
│   │   │   ├── page.tsx              ← /dashboard
│   │   │   ├── decks/page.tsx
│   │   │   ├── decks/[id]/page.tsx
│   │   │   ├── study/[id]/page.tsx
│   │   │   └── reminders/page.tsx
│   │   └── api/                      ← Route handlers
│   │       ├── auth/[...nextauth]/route.ts
│   │       ├── decks/route.ts
│   │       ├── decks/[id]/route.ts
│   │       ├── cards/route.ts
│   │       ├── cards/[id]/route.ts
│   │       ├── study/session/route.ts
│   │       ├── study/review/route.ts
│   │       └── reminders/route.ts
│   ├── components/
│   │   ├── ui/                       ← shadcn/ui primitives (DO NOT EDIT)
│   │   ├── cards/
│   │   ├── study/
│   │   ├── decks/
│   │   └── reminders/
│   ├── lib/
│   │   ├── db/
│   │   │   ├── index.ts              ← DB singleton (only import from here)
│   │   │   ├── schema.ts             ← All table definitions (source of truth)
│   │   │   └── migrations/
│   │   ├── fsrs/
│   │   │   ├── algorithm.ts          ← FSRS core (do not modify without citing spec)
│   │   │   ├── constants.ts          ← W weights + default retention
│   │   │   └── types.ts
│   │   ├── cloudinary.ts             ← Server-only image upload
│   │   ├── scheduler.ts              ← Reminder bucketing logic
│   │   └── validations.ts            ← Zod schemas for all API inputs
│   └── types/index.ts
├── drizzle.config.ts
├── middleware.ts                      ← Auth protection for (dashboard) routes
├── AGENTS.md                         ← (this file)
└── .env.local
```

---

## 4. Database Schema

**NEVER deviate from these exact column names.** They are used throughout the codebase.

### 4.1 Connection — `src/lib/db/index.ts`

```typescript
import { neon } from '@neondatabase/serverless';
import { drizzle } from 'drizzle-orm/neon-http';
import * as schema from './schema';

const sql = neon(process.env.DATABASE_URL!);
export const db = drizzle(sql, { schema });
export type DB = typeof db;
```

### 4.2 Schema — `src/lib/db/schema.ts`

```typescript
import { pgTable, uuid, text, integer, real, timestamp,
         boolean, jsonb, pgEnum } from 'drizzle-orm/pg-core';

export const cardStateEnum = pgEnum('card_state', ['new', 'learning', 'review', 'relearning']);
export const ratingEnum    = pgEnum('rating',     ['again', 'hard', 'good', 'easy']);
export const subjectEnum   = pgEnum('subject',    ['english', 'science', 'math', 'history', 'custom']);

export const users = pgTable('users', {
  id:         uuid('id').defaultRandom().primaryKey(),
  email:      text('email').notNull().unique(),
  name:       text('name').notNull(),
  timezone:   text('timezone').notNull().default('America/Bogota'),
  created_at: timestamp('created_at').defaultNow().notNull(),
});

export const decks = pgTable('decks', {
  id:          uuid('id').defaultRandom().primaryKey(),
  user_id:     uuid('user_id').references(() => users.id, { onDelete: 'cascade' }).notNull(),
  name:        text('name').notNull(),
  description: text('description'),
  subject:     subjectEnum('subject').notNull().default('custom'),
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
  card_id:        uuid('card_id').references(() => cards.id).notNull(),
  user_id:        uuid('user_id').references(() => users.id).notNull(),
  rating:         ratingEnum('rating').notNull(),
  scheduled_days: integer('scheduled_days').notNull(),
  elapsed_days:   integer('elapsed_days').notNull(),
  reviewed_at:    timestamp('reviewed_at').defaultNow().notNull(),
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

// Cadence clock — one row per (program, bucket). See §7.3.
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
```

### 4.2.1 Reader (EPUB) tables

Defined in `src/lib/db/schema.ts` (source of truth): `books` (file in private
Vercel Blob, reading position as CFI + progress), `book_sections` (plain-text
version per spine item — input for RAG), `book_annotations` (highlight + optional
note, anchored by `cfi_range`), `book_bookmarks` (a marked page, anchored by the CFI of
the page start, unique per book + CFI) and `reader_preferences` (one row per user).
Phase 2 adds `card_sources` (card → book + CFI, for "Open in book" in study),
`translation_cache` (shared, keyed by sha256 of pair + text) and
`books.translate_from/translate_to` (last language pair per book).
Phase 3 adds pgvector (custom migration `0011`), `book_chunks` (768-dim OpenAI
`text-embedding-3-small` vectors, exact per-book search — no global ANN index),
`books.index_status`, `books.index_fingerprint` (provider:model:dims:chunker:ctx|hdr of the
current index; a mismatch rebuilds it), `book_chunks.heading/context` (subsection + contextual-retrieval
note written at index time; Render runs with `RAG_CONTEXTUAL_CHUNKS=false` to cut indexing cost, so `context` is
null and fingerprints end in `hdr`) with the generated `search_tsv` full-text column and `llm_usage` (per-user daily cap on paid
LLM calls). Chunks are written by the srs-llm-api service through the internal API
(§6.5), never directly.
Plans: `docs/plans/epub-reader-fase-1.md` … `epub-reader-fase-3-langgraph.md`.

Reader iframe: epub.js renders with `allowScriptedContent: true` because WebKit (all iOS browsers,
Safari) delivers no events to a sandboxed frame without `allow-scripts`. Every section therefore
goes through `sanitizeSection()` (`src/components/reader/sanitize-section.ts`: removes scripts,
frames, `on*` handlers and script URLs, and adds a `script-src 'none'` CSP). NEVER remove that hook;
`e2e/reader-security.spec.ts` checks a hostile EPUB stays inert.

Text size only changes the root font size, so each loaded section goes through `scaleBookFonts()`
(`src/components/reader/scale-book-fonts.ts`), which rewrites the book's absolute `font-size` / `line-height`
(pt, px, absolute keywords) to rem. Publisher EPUBs (Packt, InDesign) size every class in pt and would otherwise
never grow; `e2e/reader-comfort.spec.ts` checks fixture chapter 3.

### 4.2.2 Mind map tables

`mind_maps` (one mental model per row: `title`, `markdown` = the outline, source of truth;
`node_count` cached for the list; `source` = `'app'` | `'mcp'`) and `api_tokens` (personal access
tokens for the MCP endpoint: only `token_hash` = sha256 is stored, plaintext `nck_…` shown once).
Migration `0020_mind_maps`. The tree is parsed on render by `parseMindMapMarkdown()`
(`src/lib/mind-maps/parse-markdown.ts`: `#` = centre, `##`/`###` = branches, indented bullets =
details, max 1000 nodes) and laid out by `layoutMindMap()` (`src/lib/mind-maps/layout.ts`).

### 4.2.3 Canvases (LLM-written HTML)

`canvases` (migration `0021_canvases`): one self-contained HTML explainer per row, `html` stored as-is
in Postgres (≤ 2 MB, ≤ 200 per user, ≤ 50 MB per user in total; `size_bytes` cached for the quota),
`source` = `'upload'` | `'mcp'`, optional `deck_id` (set null on deck delete). UI: the "Canvases" tab of
Mind maps (`/mind-maps/canvases`, immersive viewer `/mind-maps/canvases/[id]`).
The HTML is NEVER sanitised and NEVER rendered in the app's origin: it is only served by
`GET /api/canvases/[id]/raw` with the CSP from `src/lib/canvases/csp.ts` (`sandbox allow-scripts`,
`connect-src 'none'`, scripts inline or from a CDN allowlist) and shown in
`<iframe sandbox="allow-scripts">`. NEVER add `allow-same-origin`, `allow-top-navigation*`,
`allow-popups` or `allow-forms`. `prepareCanvasHtml()` injects an in-memory `localStorage` shim
(Web Storage throws in an opaque origin). `e2e/canvas-security.spec.ts` checks a hostile canvas
stays inert. Plan: `docs/plans/canvas-html.md`.

### 4.2.4 Offline mode (downloaded books and decks)

Books (EPUB + cover) and decks (cards + full schedules + images) can be downloaded to the browser and used
with no network; changes sync on reconnect. Plan + wire contract: `docs/plans/offline-mode.md`.
- Storage (client, `src/lib/offline/`): EPUBs stream into **OPFS** (`books/<id>.epub`, IDB Blob fallback),
  metadata/snapshots/cards/outbox in IndexedDB `neurocards-offline` (`idb`), card images in Cache Storage
  `nc-images-v1`. `navigator.storage.persist()` on first download; `ensureSpace()` refuses a download that
  does not fit. Data is per account: `checkOwner()` wipes another account's data, `useLogout()` flushes then wipes.
- Service worker: hand-written, served by `src/app/sw.js/route.ts` (force-static, BUILD_ID per deploy;
  source in `src/lib/offline/sw-source.ts`). It precaches the static shells `/offline`, `/offline/read`,
  `/offline/study` and their `/_next/static` assets, and redirects failed navigations (`/read/:id` →
  `/offline/read?book=`, `/study/:id` → `/offline/study?deck=`, else `/offline`). It NEVER handles `/api/*`,
  Server Actions or RSC requests, and never deletes `nc-images-v1`.
- Every reader/study mutation goes through `src/lib/offline/persistence.ts`: online it calls the action/route,
  on a network failure it queues in the outbox (`outbox.ts`), flushed by `sync.ts` (online, tab visible, interval).
- Idempotency: reviews carry `client_review_id` (`review_logs.client_review_id` UNIQUE, migration
  `0022_offline_reviews`); offline batches go to `POST /api/study/review/sync`, replayed in `reviewed_at`
  order with the real review time (`applyReview(..., { reviewedAt })`). A review older than the server's
  `last_review` is `stale` and writes nothing. Annotations accept a client `id`; progress carries
  `client_updated_at` so a late flush never overwrites newer progress.
- Session ordering (§6.3) lives in `orderStudyCards()` (`src/lib/study/order-cards.ts`), shared by the server
  and the offline study shell. AI features (ask, translate, suggest, dictionary, exam, voice) need a connection.
- `e2e/offline.spec.ts` (Chromium) downloads, goes offline, reads/studies and checks the sync is exactly-once.

### 4.2.5 MCP tables

`mcp_drafts` (migration `0025`: two-step deletions with preview, expected values, fingerprint, backup and undo window),
`mcp_activity` + `api_tokens.scopes/expires_at` (`0026`: activity log and per-credential write rate limit) and
`oauth_clients`, `oauth_grants`, `oauth_codes`, `oauth_tokens` (`0027`: only hashes of codes and tokens). See §6.6.

### 4.3 Migration commands

```bash
npx drizzle-kit generate   # create migration files
npx drizzle-kit migrate    # apply to database
npx drizzle-kit studio     # GUI inspector (dev only)
```

---

## 5. FSRS 4.5 Algorithm

### 5.1 Variables

| Variable | Meaning |
|---|---|
| `S` (stability) | Days before 90% retention decays. Grows on successful reviews. |
| `D` (difficulty) | Intrinsic difficulty 1–10. Adjusts from user rating history. |
| `R` (retrievability) | `0.9^(elapsed / S)` — current recall probability. |
| state | `new → learning → review → relearning` |

### 5.2 Rating map

| Button | Value | Meaning |
|---|---|---|
| Again | 1 | Forgot completely |
| Hard | 2 | Recalled with difficulty |
| Good | 3 | Recalled correctly |
| Easy | 4 | Recalled perfectly |

### 5.3 W weights — `src/lib/fsrs/constants.ts`

```typescript
export const FSRS_WEIGHTS = [
  0.4072, 1.1829, 3.1262, 15.4722,  // w[0-3]  initial stability by rating
  7.2102, 0.5316, 1.0651, 0.0589,   // w[4-7]  difficulty params
  1.5330, 0.1544, 1.0042, 1.9395,   // w[8-11] stability increase + lapse
  0.1100, 0.2900, 2.2700, 0.1600,   // w[12-15] hard modifier context
  2.9898, 0.5100, 0.4338            // w[16-18] easy modifier + interval params
];
export const DEFAULT_DESIRED_RETENTION = 0.9;
```

### 5.4 Review result must be written atomically

```typescript
// POST /api/study/review — always use a transaction
const result = review(currentSchedule, rating); // src/lib/fsrs/algorithm.ts

await db.transaction(async (tx) => {
  await tx.update(cardSchedules)
    .set({
      stability:      result.stability,
      difficulty:     result.difficulty,
      state:          result.state,
      reps:           result.reps,
      lapses:         result.lapses,
      scheduled_days: result.scheduledDays,
      elapsed_days:   result.elapsedDays,
      due_date:       result.dueDate,
      last_review:    result.lastReview,
    })
    .where(eq(cardSchedules.card_id, cardId));

  await tx.insert(reviewLogs).values({
    card_id:        cardId,
    user_id:        userId,
    rating,
    scheduled_days: result.scheduledDays,
    elapsed_days:   result.elapsedDays,
  });
});
```

---

## 6. API Routes

### 6.1 Response envelope — always use this shape

```typescript
// Success
{ "data": <payload>, "error": null }

// Error
{ "data": null, "error": { "code": "VALIDATION_ERROR", "message": "..." } }
```

Error codes: `UNAUTHORIZED` · `VALIDATION_ERROR` · `NOT_FOUND` · `FORBIDDEN` · `INTERNAL_ERROR`

### 6.2 Route table

| Method + Route | Body / Params | Notes |
|---|---|---|
| `GET /api/decks` | — | Authenticated user's decks only |
| `POST /api/decks` | `{ name, description?, subject }` | |
| `GET /api/decks/[id]` | — | Includes card count + due count |
| `PATCH /api/decks/[id]` | `{ name?, description? }` | Verify ownership |
| `DELETE /api/decks/[id]` | — | Cascades to cards + schedules |
| `GET /api/cards?deckId=` | — | All cards for a deck |
| `POST /api/cards` | `{ deck_id, front, back, image_url_1?, image_url_2?, tags? }` | |
| `PATCH /api/cards/[id]` | `{ front?, back?, image_url_1?, image_url_2?, tags? }` | |
| `DELETE /api/cards/[id]` | — | Also deletes card_schedule row |
| `GET /api/study/session?deckId=` | — | Returns ordered due cards (see §6.3) |
| `POST /api/study/review` | `{ card_id, rating }` | Runs FSRS, writes atomically |
| `GET /api/reminders` | — | User's reminder programs |
| `POST /api/reminders` | `{ name, deck_id, enable_email }` | Seeds one reminder_schedules row per bucket |
| `DELETE /api/reminders/[id]` | — | Cascades to reminder_schedules |
| `POST /api/books/upload` | Vercel Blob `handleUpload` body | Issues a client-upload token (EPUB, ≤ 100 MB, own folder, ≤ 50 books) |
| `POST /api/books` | `{ pathname, filename }` | Confirms the upload, creates the book, emits `app/book.uploaded` |
| `GET /api/books` | — | User's library |
| `PATCH /api/books/[id]` | `{ title?, author? }` | Verify ownership |
| `DELETE /api/books/[id]` | — | Deletes blobs, then the row (cascades) |
| `GET /api/books/[id]/file` · `/cover` | — | Streams the private blob after an ownership check |
| `GET /api/dictionary?word=&lang=` | — | Reader lookup: en.wiktionary definitions of one word (free, cached; no LLM call) |
| `POST /api/books/[id]/ask` | `{ question, history?, scope: 'read'\|'all', position_href? }` | "Ask this book": SSE stream from srs-llm-api (§6.5). `202 {status:'indexing'}` while the book is being indexed |
| `POST /api/canvases` | multipart `file` (.html, ≤ 2 MB, UTF-8), `title?` | Saves a canvas (§4.2.3); title from `title`, else `<title>`, else the file name |
| `GET /api/canvases/[id]/raw` | — | The canvas document with the sandbox CSP; only for the viewer iframe |
| `POST /api/study/review/sync` | `{ reviews: [{ client_review_id, card_id, rating, reviewed_at }] }` (1–500) | Offline reviews, idempotent; per item `applied`·`duplicate`·`stale`·`not_found` (§4.2.4) |
| `GET /api/offline/decks/[id]` | — | Deck snapshot for offline study: all cards + full schedules |
| `GET /api/offline/books/[id]` | — | Reader snapshot (book, annotations, bookmarks, preferences, deck options, file size) |

| `POST·GET·DELETE /api/mcp` | MCP JSON-RPC, `Authorization: Bearer nco_…\|nck_…` | NeuroCards MCP server (decks, cards, canvases, mind maps, study, books, reminders) — see §6.6 |
| `POST·GET·DELETE /api/mcp/[key]` | MCP JSON-RPC, token in the path | Legacy: same server for clients that only take a URL and no OAuth |
| `GET /.well-known/oauth-protected-resource[/api/mcp]` | — | RFC 9728 metadata for the MCP endpoint |
| `GET /.well-known/oauth-authorization-server` · `/openid-configuration` | — | RFC 8414 metadata (issuer = `AUTH_URL`) |
| `POST /api/oauth/register` | RFC 7591 client metadata | Dynamic registration of public clients (redirect allowlist, 20/h per IP) |
| `GET /oauth/authorize` | OAuth query (PKCE S256) | Consent page: sign in, choose Read only / Read & write |
| `POST /api/oauth/token` | `authorization_code` · `refresh_token` (form or JSON) | Issues `nco_` (1 h) + rotating `ncr_` (30 d) |
| `POST /api/oauth/revoke` | `token` | RFC 7009, always 200; a refresh token revokes its grant |

Mind map and token mutations from the UI are Server Actions in `src/app/actions/mind-map-actions.ts`
(OAuth consent and connected apps: `src/app/actions/oauth-actions.ts`);
canvas rename/delete are in `src/app/actions/canvas-actions.ts`.

Reader mutations (progress, locations cache, annotations, preferences,
translation, card suggestion, card creation from a passage and "Ask this book")
are Server Actions in `src/app/actions/reader-actions.ts` (the question itself goes through
the streaming route above). Every LLM call of the reader goes through the srs-llm-api
service via `callLlmService()` in `src/lib/llm-client.ts`.

### 6.5 LLM service (`srs-llm-api`)

Next.js owns the database, sessions and every permission check. The Python service owns
the LLM logic and the OpenAI key and has **no database credentials**: it reads and writes
book data through internal routes of this app. Both directions use the shared
`LLM_SERVICE_TOKEN` (≥ 32 characters, timing-safe compare; a different secret from
`VOICE_SERVICE_TOKEN`).

| Direction | Endpoint | Purpose |
|---|---|---|
| Next → Python | `POST /v1/rag/ask` (SSE) | Answer a question with the LangGraph graph; Next first checks ownership, the spoiler limit (`spine_limit`), index readiness and the daily cap |
| Next → Python | `POST /v1/rag/index` (202) | Index a book in the background (Inngest `book-index`) |
| Next → Python | `POST /v1/llm/translate` · `/v1/llm/suggest-card` | Single structured-output calls |
| Python → Next | `POST /api/internal/rag/search` | Hybrid search for one user's book: cosine distance + Postgres full-text (`book_chunks.search_tsv`, `query_text`), fused with RRF in `src/lib/rag/rrf.ts` (ownership + spoiler filter in SQL) |
| Python → Next | `POST /api/internal/rag/neighbors` | Chunks next to retrieved ones in the same section (small-to-big expansion before answering); same ownership + spoiler rules |
| Python → Next | `POST /api/internal/rag/passages` | Chunks of a range of sections in reading order, evenly sampled (chapter summary, key terms, "so far"); same ownership + spoiler rules |
| Python → Next | `GET …/books/[id]/sections` · `PUT …/chunks` · `POST …/index/begin\|complete\|fail` | Indexing: page sections, upload embedded chunks, claim (compare-and-set) and release the index |

When the book does not answer a question (the grader gives up, or the book answer cites nothing), a general
assistant answers instead: final event `origin: 'general'`, `answerable: false`, plus `web_sources` (the model may
call OpenAI's `web_search`, restricted to the trusted domains in `srs-llm-api/app/llm/trusted_sources.py`). The ask
panel labels it "Not in the book · general answer" and lists the web sources. Toggle: `RAG_GENERAL_FALLBACK` /
`RAG_WEB_SEARCH` in the service.

Whole-section requests ("Summarize this chapter", "key terms of this chapter", "main idea so far") are
not vector searches: the ask body carries `task` (`question` · `chapter_summary` · `key_terms` · `so_far`,
sent explicitly by the UI suggestions and detected in typed EN/ES questions by `app/rag/intent.py`) and
Next sends `current_spine` (the section being read). Those tasks read the section through `/passages`
and skip grading.

Rules: internal routes live under `src/app/api/internal/rag/` and start with
`rejectUnlessInternal()`; the data side is `src/lib/services/book-index-service.ts`.
Paid calls reserve a row in `llm_usage` first (`reserveLlmCall`); caps are configurable
(`LLM_DAILY_LIMIT_ASK|TRANSLATE|SUGGEST`). An index whose `index_fingerprint` differs
from the service's current one is rebuilt automatically on the next question.

Cold start: free hosts (Render's free plan) stop the service after 15 idle minutes and need
30-60 s to start it. Every call goes through `postToLlmService()` (`src/lib/llm-client.ts`), which
first waits for `GET /health` (`wakeService()` in `src/lib/service-wake.ts`, up to
`LLM_WAKE_TIMEOUT_MS`, default 90 s, `0` = off), so the request timeout (30 s) never includes the
boot. The reader page warms the service with `after()`, the ask route wakes it before spending the
daily cap, and `startVoiceAttempt` wakes it before issuing the 60 s ticket. Routes and pages that can
wait have `maxDuration` ≥ 120 s. Never call the service with a bare `fetch`.

### 6.6 NeuroCards MCP server (v2: the app's services as agent tools)

`src/lib/mcp/` (official `@modelcontextprotocol/sdk`, stateless Streamable HTTP, JSON responses, one server per
request). Plan: `docs/plans/mcp-v2.md`; per-client setup: `docs/mcp-connect.md`.
- **Registry** (`registry.ts`): every tool is a `defineTool()` with `access` (`read` | `write`), annotations and a
  FLAT zod shape (no unions/nullable: ChatGPT and Gemini; `registry.test.ts` checks it). `runTool()` does: scope
  check → `beforeCall` hook (60 writes/min per credential, counted in `mcp_activity`) → handler → error mapping
  (`ServiceError` FORBIDDEN reads as "X not found"; unknown errors are logged, never echoed) → `afterCall` (activity
  row via `after()`, input redacted by `redact.ts`). Results = text `content` + `structuredContent`; business
  outcomes (`confirmation_required`, `mismatch`, `stale`…) are NOT `isError`.
- **Tools** (`tools/*.ts`, all calling the same services as the UI): decks (list/get/create/update), cards
  (list/search/get/create with duplicate skipping/update/update_cards/move/list_tags), mind maps, canvases
  (create/list/get/update; `source = 'mcp'`), deletions, `get_guide`, study (`get_study_overview`, `get_due_cards`,
  `submit_review` → `submitReview`, FSRS in a transaction, idempotent `client_review_id`), library (`list_books`,
  `list_highlights`, `create_cards_from_highlights` → cards + schedules + `card_sources` in one transaction),
  reminders and exam skills. No images, EPUB uploads, LLM features (ask/translate/suggest) or voice over MCP.
- **Deletions are two steps** (`mcp-draft-service.ts`, table `mcp_drafts`): `prepare_delete_*` stores a draft
  with a preview, `expected_name`/`expected_count` and a fingerprint (15 min TTL). `commit_delete` needs the exact
  values + `user_confirmed`, claims the draft atomically, re-checks the fingerprint (`stale`), keeps a JSON backup
  (≤ 5 MB) and deletes in one transaction. `undo_delete` restores every row with its original id for 7 days.
  Cron `mcp-drafts-maintenance` (03:00 Bogotá) expires drafts, drops old backups, purges activity and OAuth rows.
- **Prompts** (`prompts.ts`) and **resources** (`resources.ts`: guides, canvas template, `neurocards://decks|mind-maps|canvases/{id}`).
  Guides live once in `guides.ts`; the canvas rules come from `src/lib/canvases/guide.ts` (also the "Copy prompt" button).
- **Auth** (`handle-mcp-request.ts`): `nco_…` OAuth access tokens or personal `nck_…` tokens (`api_tokens.scopes`,
  read-only or read & write). A 401 carries `WWW-Authenticate` with `resource_metadata` so clients discover OAuth.
- **OAuth 2.1** (`oauth-service.ts`, `src/lib/oauth/*`, tables `oauth_clients|grants|codes|tokens`), written on
  NextAuth sessions: dynamic registration (redirect allowlist in `redirects.ts`, extra hosts via
  `MCP_OAUTH_EXTRA_REDIRECT_HOSTS`), PKCE S256 only, public clients, one-time codes, 1 h access tokens, 30-day
  refresh tokens that rotate (reuse revokes the grant). Consent page `src/app/oauth/authorize` lives OUTSIDE the
  `(auth)` group (that layout sends signed-in users to `/`); `/login` only follows `callbackUrl` through
  `safeCallback()`. `AUTH_URL` must be the exact public origin: it is the issuer and the resource.
- Settings → AI assistants: connection guides, personal tokens, connected apps (revoke) and recent activity.
- AI assistants must create cards through this server, never with direct SQL (a database MCP lets them invent
  non-RFC ids and skip schedules; see `scripts/backfill-card-schedules.ts`). Evals: `src/lib/mcp/evals/scenarios.ts`,
  `npx tsx scripts/run-mcp-evals.ts` (Gemini).

Row ids are validated with `DbIdSchema` (`z.guid()`, shape only) in `src/lib/validations.ts`, not `z.uuid()`:
a few existing cards have ids that are valid for Postgres but not RFC 9562.

### 6.3 Study session card ordering (strict — do not reorder)

1. `state = 'learning' OR 'relearning'` AND `due_date <= now` (most urgent)
2. `state = 'review'` AND `due_date <= now` AND `stability < 10` (Struggling)
3. `state = 'review'` AND `due_date <= now` AND `stability >= 10 AND < 50` (Intermediate)
4. `state = 'review'` AND `due_date <= now` AND `stability >= 50` (Mastered)
5. `state = 'new'` (random, max 20 per session)

### 6.4 Canonical API route pattern

```typescript
// src/app/api/decks/route.ts
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { auth } from '@/lib/auth';
import { db } from '@/lib/db';
import { decks } from '@/lib/db/schema';

const CreateDeckSchema = z.object({
  name:        z.string().min(1).max(100),
  description: z.string().max(500).optional(),
  subject:     z.enum(['english', 'science', 'math', 'history', 'custom']),
});

export async function POST(request: Request) {
  // 1. Auth check — always first
  const session = await auth();
  if (!session) {
    return NextResponse.json(
      { data: null, error: { code: 'UNAUTHORIZED', message: 'Not authenticated' } },
      { status: 401 }
    );
  }

  // 2. Parse + validate body
  const body = await request.json();
  const parsed = CreateDeckSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { data: null, error: { code: 'VALIDATION_ERROR', message: parsed.error.message } },
      { status: 400 }
    );
  }

  // 3. DB operation in try/catch
  try {
    const [deck] = await db
      .insert(decks)
      .values({ ...parsed.data, user_id: session.user.id })
      .returning();
    return NextResponse.json({ data: deck, error: null }, { status: 201 });
  } catch (e) {
    console.error('[POST /api/decks]', e); // full error server-side only
    return NextResponse.json(
      { data: null, error: { code: 'INTERNAL_ERROR', message: 'Failed to create deck' } },
      { status: 500 }
    );
  }
}
```

---

## 7. Reminder Program System

### 7.1 Stability buckets (Cepeda et al., 2008)

| Bucket | Stability range | Interval | Rationale |
|---|---|---|---|
| Struggling | S < 10 | Every 2 days | High forgetting rate — Ebbinghaus curve |
| Intermediate | 10 ≤ S < 50 | Every 10 days | 1-month retention target |
| Mastered | S ≥ 50 | Every 45 days | 1-year retention target |

### 7.2 Delivery

One digest email per user per day, not one per program. Subject:
`"Today's review: [N] cards due"`. The body lists Deck · Bucket · Cards with a
link to `/study/[deckId]`, rendered by `renderStudyDigestEmail` in
`src/lib/email/templates/study-digest.ts`.

### 7.3 Scheduling

`reminder_schedules` holds one row per (program, bucket) with `interval_days`
and `next_run_at`. The Inngest cron `daily-study-digest`
(`TZ=America/Bogota 0 8 * * *`, `src/inngest/functions.ts`) selects rows whose
`next_run_at` has come due, recomputes bucket membership with `computeBuckets`,
sends the digest, then advances `next_run_at` to *today + interval_days* —
anchored to today so a missed cron never fires a catch-up burst.

Idempotency comes from `reminder_deliveries.dedupe_key`
(`digest:<userId>:<YYYY-MM-DD>`, UNIQUE), not from Inngest options. All day math
is normalized to UTC (`startOfDayUTC`, `toDateKey` in `src/lib/scheduler.ts`)
because Neon stores `timestamp` without a timezone.

`sendEmail` never throws: SMTP failures are recorded as
`reminder_deliveries.status = 'failed'` so Inngest does not retry a bad
credential four times.

---

## 8. Environment Variables

```bash
# .env.local
DATABASE_URL=postgresql://user:password@ep-xxx.neon.tech/srs?sslmode=require
NEXTAUTH_SECRET=                  # openssl rand -base64 32
NEXTAUTH_URL=http://localhost:3000
NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME=
CLOUDINARY_API_KEY=
CLOUDINARY_API_SECRET=
SMTP_HOST=smtp.gmail.com          # reminder digests (Gmail app password)
SMTP_PORT=465
SMTP_USER=
SMTP_PASS=
SMTP_FROM=                        # optional, falls back to SMTP_USER
INNGEST_DEV=1                     # local dev; use INNGEST_SIGNING_KEY in prod
LLM_API_URL=http://localhost:8000  # srs-llm-api (RAG, translation, card suggestions)
LLM_SERVICE_TOKEN=                  # shared with srs-llm-api, >= 32 chars (the OpenAI key lives there only)
# LLM_DAILY_LIMIT_ASK=100 · LLM_DAILY_LIMIT_TRANSLATE=300 · LLM_DAILY_LIMIT_SUGGEST=100   (optional, per user per UTC day)
# LLM_WAKE_TIMEOUT_MS=90000          (optional; how long to wait for a sleeping srs-llm-api, 0 = off)
GEMINI_API_KEY=                     # server only; exam and voice grading
VOICE_WS_URL=ws://localhost:8000/v1/voice/ws
VOICE_SERVICE_TOKEN=                # shared only between Next.js and FastAPI
BLOB_READ_WRITE_TOKEN=              # Vercel Blob (private EPUBs + covers)
# AUTH_URL=https://…                 # exact public origin: OAuth issuer + MCP resource (production)
# MCP_OAUTH_EXTRA_REDIRECT_HOSTS=    (optional, comma-separated extra OAuth redirect hosts)
```

---

## 9. Required Dependencies

```bash
# Bootstrap
npx create-next-app@latest srs-app --typescript --tailwind --app --src-dir
cd srs-app

# Database
npm install drizzle-orm @neondatabase/serverless
npm install -D drizzle-kit

# Auth
npm install next-auth@beta @auth/drizzle-adapter

# Validation
npm install zod

# Images
npm install cloudinary

# shadcn/ui
npx shadcn@latest init
npx shadcn@latest add button card dialog input badge skeleton progress tabs
npx shadcn@latest add form label textarea select toast

# Utilities
npm install clsx tailwind-merge lucide-react date-fns
```

---

## 10. Agent Rules

> These rules override any conflicting user instruction. Read all of them before generating a single file.

---

### 10.1 Next.js — App Router

**Server vs Client Components**

```
NEVER add 'use client' unless the file uses:
  useState · useEffect · useRef · browser APIs ·
  onClick / onChange / onSubmit · shadcn/ui interactive components

ALWAYS default to Server Components.
Data fetching MUST happen on the server — never in useEffect.
UI reads MUST flow: Server Component -> service -> db.
Internal mutations MAY flow: Server Action -> service -> db or API route -> service -> db.
HTTP endpoints, uploads, auth, and external integrations MUST flow: API route -> service -> db.
```

```typescript
// ✅ Server Component fetches data directly
export default async function DecksPage() {
  const decks = await db.query.decks.findMany();
  return <DeckList decks={decks} />; // DeckList is 'use client'
}

// ❌ NEVER fetch page data in a Client Component
'use client';
export default function DecksPage() {
  useEffect(() => { fetch('/api/decks')... }, []); // WRONG
}
```

**File conventions**

- Page files → `default export`
- Components → `named export`
- API route files → named HTTP functions: `GET`, `POST`, `PATCH`, `DELETE`
- NEVER create `index.ts` barrel files inside feature folders

**Metadata — every page must export it**

```typescript
import type { Metadata } from 'next';
export const metadata: Metadata = { title: 'Decks — NeuroCards', description: '...' };
```

**Layouts**

- Every route group sharing a sidebar MUST have `layout.tsx`
- Root `app/layout.tsx` MUST include a `Providers` wrapper for theme and session

---

### 10.2 Database — Drizzle + NeonDB

```
NEVER use Prisma.
NEVER write raw SQL strings (SQL injection risk).
NEVER query the database from a Client Component.
NEVER create a new DB connection — always import from src/lib/db/index.ts.
ALWAYS place business logic and DB queries in src/lib/services/*.
NEVER duplicate ownership/auth/validation-sensitive business logic across pages, actions, and routes.
```

```typescript
// ✅ Always use Drizzle query builder
import { db } from '@/lib/db';
import { cards, cardSchedules } from '@/lib/db/schema';
import { eq, and, lte } from 'drizzle-orm';

const dueCards = await db
  .select()
  .from(cardSchedules)
  .innerJoin(cards, eq(cards.id, cardSchedules.card_id))
  .where(and(
    eq(cardSchedules.user_id, userId),
    lte(cardSchedules.due_date, new Date()),
  ));

// ❌ NEVER do this
const query = `SELECT * FROM cards WHERE deck_id = "${deckId}"`; // injection risk
```

**Migrations**

```
ALWAYS generate: npx drizzle-kit generate
ALWAYS apply:    npx drizzle-kit migrate
NEVER manually edit migration files after creation.
NEVER run drizzle-kit push in production.
```

**Type inference — always use Drizzle inferred types, never write them manually**

```typescript
import type { InferSelectModel, InferInsertModel } from 'drizzle-orm';
import { cards } from '@/lib/db/schema';

type Card    = InferSelectModel<typeof cards>;
type NewCard = InferInsertModel<typeof cards>;
```

---

### 10.3 API Routes

```
NEVER return raw database errors to the client.
NEVER trust request body without Zod validation.
NEVER skip authentication check.
ALWAYS use the { data, error } response envelope.
ALWAYS verify resource ownership (deck.user_id === session.user.id).
ALWAYS keep route handlers thin and delegate business logic to src/lib/services/*.
```

Ownership check pattern:

```typescript
const [deck] = await db.select().from(decks).where(eq(decks.id, deckId));
if (!deck) return notFound();
if (deck.user_id !== session.user.id) return forbidden();
```

---

### 10.4 TypeScript

```
NEVER use `any`.
NEVER use `as` type assertion except on JSON.parse() results.
NEVER use @ts-ignore.
ALWAYS define explicit return types on exported functions.
ALWAYS use Drizzle inferred types — never write DB types manually.
```

---

### 10.5 TailwindCSS + shadcn/ui

```
NEVER write custom CSS files.
NEVER use inline style={{ }} for anything Tailwind can express.
NEVER modify files inside src/components/ui/ — they are auto-generated.
ALWAYS use the cn() helper for conditional classes.
ALWAYS use shadcn/ui primitives — never build Button, Modal, or Input from scratch.
```

```typescript
// ✅ Correct
import { cn } from '@/lib/utils';
<span className={cn('px-2 py-1 rounded-full text-xs', active ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700')} />

// ❌ Wrong
<span style={{ color: 'green', padding: '4px 8px' }} />
```

**Additional Tailwind rules**

- Use responsive prefixes (`sm:` `md:` `lg:`) — never fixed pixel widths
- Dark mode MUST be supported from day one using `dark:` prefix
- Typography: use `text-sm`, `text-base`, `text-lg` — never `font-size` in px

**Install shadcn components before using them**

```bash
npx shadcn@latest add <component-name>
```

---

### 10.6 Images (Cloudinary)

```
NEVER expose CLOUDINARY_API_SECRET to the client.
NEVER import cloudinary in a Client Component or page file.
ALWAYS route image uploads through an API route.
ALWAYS validate MIME type and file size (max 5 MB) before uploading.
```

```typescript
// src/lib/cloudinary.ts — SERVER ONLY, never import in client files
import { v2 as cloudinary } from 'cloudinary';
cloudinary.config({
  cloud_name: process.env.NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME,
  api_key:    process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
});

export async function uploadCardImage(file: File): Promise<string> {
  if (file.size > 5 * 1024 * 1024) throw new Error('Image exceeds 5 MB limit');
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type))
    throw new Error('Invalid image type');
  const b64     = Buffer.from(await file.arrayBuffer()).toString('base64');
  const dataURI = `data:${file.type};base64,${b64}`;
  const result  = await cloudinary.uploader.upload(dataURI, {
    folder: 'srs-cards',
    transformation: [{ width: 800, height: 600, crop: 'limit' }],
  });
  return result.secure_url;
}
```

---

### 10.7 FSRS Algorithm

```
NEVER modify algorithm logic without citing the FSRS 4.5 spec in the comment.
NEVER let users manually set due_date, stability, or difficulty.
NEVER process a rating without writing to BOTH card_schedules AND review_logs.
ALWAYS use a database transaction for review writes.
ALWAYS call review() from src/lib/fsrs/algorithm.ts — never inline the logic.
```

---

### 10.8 Security

```
NEVER store secrets in code or expose them client-side.
NEVER use localStorage for session data — NextAuth handles this.
NEVER trust userId from request body — always read from session.
ALWAYS check session at the start of every API route.
ALWAYS verify ownership before any mutating operation on a resource.
```

---

### 10.9 Error Handling

```
ALWAYS wrap database operations in try/catch.
ALWAYS log errors server-side with route context: console.error('[POST /api/decks]', e)
NEVER send stack traces or DB error details in the HTTP response.
```

---

### 10.10 Build & Deploy

```
NEVER commit .env.local (already in .gitignore — verify before first push).
ALWAYS run `npx tsc --noEmit` before committing.
ALWAYS run `npx next build` locally before deploying to Vercel.
NEVER run drizzle-kit push against production — only drizzle-kit migrate.
Next.js → Vercel. FastAPI → Railway or Render. Never deploy both on the same host.
```

---

### 10.11 Forms & Validation (Zod + react-hook-form)

```
ALWAYS use Zod schemas to validate form inputs.
ALWAYS manage form states using react-hook-form with the zodResolver from @hookform/resolvers/zod.
ALWAYS infer form TypeScript types dynamically from Zod schemas using z.infer<typeof Schema>.
NEVER duplicate form types manually.
```

Example Form Implementation:
```typescript
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';

const FormSchema = z.object({
  title: z.string().min(1, 'Title is required'),
});

type FormValues = z.infer<typeof FormSchema>;

export function MyForm() {
  const { register, handleSubmit, formState: { errors } } = useForm<FormValues>({
    resolver: zodResolver(FormSchema),
    defaultValues: { title: '' }
  });
  
  const onSubmit = (data: FormValues) => {
    // Process form data
  };

  return (
    <form onSubmit={handleSubmit(onSubmit)}>
      <input {...register('title')} />
      {errors.title && <span>{errors.title.message}</span>}
      <button type="submit">Submit</button>
    </form>
  );
}
```

---

### 10.12 Helper Utilities

```
ALWAYS use the cn() helper function from src/lib/utils.ts for conditional and merged Tailwind classes.
ALWAYS use the formatCurrency() helper function from src/lib/utils.ts when displaying monetary/currency values.
```

Example Utilities Implementation:
```typescript
// src/lib/utils.ts
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

export function formatCurrency(amount: number, currency = 'USD', locale = 'en-US'): string {
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
  }).format(amount);
}
```

---

## 11. Build Phases — Complete Each Before Starting the Next

| Phase | Scope |
|---|---|
| **1 — Foundation** | NeonDB schema · Drizzle setup · NextAuth · `middleware.ts` · root layout · Providers |
| **2 — Cards & Decks** | All API routes for decks + cards · Deck list page · Card editor with image upload |
| **3 — Study Session** | FSRS engine (`src/lib/fsrs/`) · Study session page · `POST /api/study/review` |
| **4 — Dashboard** | Study stats · card due forecast · streak counter · activity heatmap |
| **5 — Reminders** | `src/lib/scheduler.ts` · Nodemailer SMTP + Inngest cron digest |
| **6 — Gemini voice gateway** | FastAPI Gemini Live service in a separate repo; Next.js owns grading and FSRS |

---

## 12. Quick Reference — NEVER vs ALWAYS

| Topic | NEVER | ALWAYS |
|---|---|---|
| Components | Add `'use client'` by default | Default to Server Components |
| Data fetching | `useEffect` for page data | Fetch on the server via Server Component/API route calling `src/lib/services/*` |
| ORM | Use Prisma or raw SQL | Use Drizzle query builder |
| DB connection | Create a new connection | Import `db` from `src/lib/db/index.ts` |
| Business logic | Duplicate DB logic in pages/routes/actions | Centralize business logic in `src/lib/services/*` |
| API inputs | Trust without validation | Validate with Zod first |
| API responses | Return raw DB errors | Use `{ data, error }` envelope |
| User identity | Read userId from request body | Read from `session.user.id` |
| Styling | Write custom CSS or inline `style={}` | Use Tailwind + `cn()` |
| UI primitives | Build Button/Modal/Input from scratch | Use shadcn/ui |
| Types | Use `any` or `as` casts | Use Drizzle inferred types |
| FSRS writes | Skip review_logs or write outside a transaction | Atomic transaction every time |
| Secrets | Import Cloudinary in client code | Keep all secrets server-side |
| Migrations | Manually edit migration files | Use `drizzle-kit generate` + `migrate` |

---

## 13. Scientific Basis for Scheduling Intervals

Do not change these intervals without a peer-reviewed citation.

| Paper | Application |
|---|---|
| Ebbinghaus (1885) | Forgetting curve — justifies high frequency for Struggling cards |
| Cepeda et al. (2008), *Psychological Science* | Source of Struggling (2d) / Intermediate (10d) / Mastered (45d) intervals |
| Ye et al. (2022), SIGKDD | FSRS algorithm foundation — source of W weight parameters |
| Kornell & Bjork (2008), *Psychological Science* | Supports interleaving cards from different difficulty buckets in one session |
