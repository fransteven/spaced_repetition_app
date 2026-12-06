import { READER_THEME_VALUES, READER_FONT_VALUES, READER_SCALE_MIN, READER_SCALE_MAX } from '@/lib/reader-options';
import { MAX_CANVAS_SIZE_BYTES, MAX_CANVAS_TITLE_LENGTH, utf8ByteLength } from '@/lib/canvases/limits';
import { z } from 'zod';
import { EMBEDDING_DIMENSIONS } from '@/lib/rag/constants';
import { AUTO_DETECT, LANGUAGE_CODES } from '@/lib/translation/languages';

/**
 * Row ids. Checks the 8-4-4-4-12 hex shape that a Postgres `uuid` column accepts, not the
 * RFC 9562 version/variant bits: rows written outside the app (e.g. hand-written SQL) can
 * carry ids like `4a587baa-bd0f-e5ba-…` that `z.uuid()` rejects although they exist.
 */
export const DbIdSchema = z.guid();

export const RegisterSchema = z.object({
  name:     z.string().min(1).max(100),
  email:    z.string().email(),
  password: z.string().min(8).max(128),
});

export const LoginSchema = z.object({
  email:    z.string().email(),
  password: z.string().min(1),
});

export const CreateDeckSchema = z.object({
  name:        z.string().min(1).max(100),
  description: z.string().max(500).optional(),
  subject:     z.string().min(1).max(50),
});

export const UpdateDeckSchema = z.object({
  name:        z.string().min(1).max(100).optional(),
  description: z.string().max(500).optional(),
  subject:     z.string().min(1).max(50).optional(),
});

/** Topic tags on a card: short words, at most 10 (MCP tools and bulk edits). */
export const CardTagsSchema = z.array(z.string().trim().min(1).max(40)).max(10);

export const CardStateSchema = z.enum(['new', 'learning', 'review', 'relearning']);

export const CreateCardSchema = z.object({
  deck_id:     DbIdSchema,
  front:       z.string().min(1).max(2000),
  back:        z.string().min(1).max(2000),
  image_url_1: z.string().url().optional(),
  image_url_2: z.string().url().optional(),
  tags:        z.array(z.string()).optional().default([]),
});

export const UpdateCardSchema = z.object({
  front:       z.string().min(1).max(2000).optional(),
  back:        z.string().min(1).max(2000).optional(),
  image_url_1: z.string().url().nullable().optional(),
  image_url_2: z.string().url().nullable().optional(),
  tags:        z.array(z.string()).optional(),
});

export const CardEditorFormSchema = CreateCardSchema.pick({
  front: true,
  back: true,
}).extend({
  tags: z.string(),
});

export type CardEditorFormValues = z.infer<typeof CardEditorFormSchema>;

export const SubmitReviewSchema = z.object({
  card_id: DbIdSchema,
  rating:  z.enum(['again', 'hard', 'good', 'easy']),
  client_review_id: DbIdSchema.optional(), // retried request → idempotent (offline mode)
});

export const OFFLINE_REVIEW_MAX_FUTURE_MS = 5 * 60 * 1000;
export const OFFLINE_REVIEW_MAX_AGE_MS = 60 * 24 * 60 * 60 * 1000;
export const MAX_OFFLINE_REVIEWS_PER_SYNC = 500;

export const OfflineReviewSchema = z.object({
  client_review_id: DbIdSchema,
  card_id:          DbIdSchema,
  rating:           z.enum(['again', 'hard', 'good', 'easy']),
  reviewed_at:      z.iso.datetime({ offset: true }).refine((value) => {
    const at = new Date(value).getTime();
    const now = Date.now();
    return at <= now + OFFLINE_REVIEW_MAX_FUTURE_MS && at >= now - OFFLINE_REVIEW_MAX_AGE_MS;
  }, 'reviewed_at must be within the last 60 days and not in the future'),
});

export const SyncOfflineReviewsSchema = z.object({
  reviews: z.array(OfflineReviewSchema).min(1).max(MAX_OFFLINE_REVIEWS_PER_SYNC),
});

export const StartVoiceAttemptSchema = z.object({
  card_id: DbIdSchema,
});

export const FinishVoiceAttemptSchema = z.object({
  transcript: z.string().trim().min(1).max(6000),
  turns: z.number().int().min(1).max(3),
});

export interface CardData {
  id: string;
  front: string;
  back: string;
  image_url_1: string | null;
  image_url_2: string | null;
  tags: string[] | null;
}

export const ExamMessageSchema = z.object({
  role:    z.enum(['user', 'assistant']),
  content: z.string().min(1).max(2000),
});

export const SubmitExamTurnSchema = z.object({
  card_id:  DbIdSchema,
  messages: z.array(ExamMessageSchema).max(40),
  exam_token: z.string().max(1000).optional(),
});

export const CreateSkillSchema = z.object({
  name:   z.string().min(1).max(80),
  topic:  z.string().min(1).max(120),
  rubric: z.string().min(1).max(1000),
});

export const CreateReminderProgramSchema = z.object({
  name: z.string().min(1).max(100),
  deck_id: DbIdSchema,
  enable_email: z.boolean(),
});

export const ToggleReminderProgramSchema = z.object({
  active: z.boolean(),
});

// ── Reader (EPUB) ────────────────────────────────────────────────────────────

export const ConfirmBookUploadSchema = z.object({
  pathname: z.string().min(1).max(200),
  filename: z.string().min(1).max(255),
});

export const UpdateBookSchema = z.object({
  title:  z.string().trim().min(1).max(300).optional(),
  author: z.string().trim().max(300).nullable().optional(),
});

export const ReadingProgressSchema = z.object({
  book_id:  DbIdSchema,
  cfi:      z.string().min(1).max(2000),
  progress: z.number().min(0).max(1),
  client_updated_at: z.iso.datetime({ offset: true }).optional(), // offline flush: never overwrite newer progress
});

export const BookLocationsSchema = z.object({
  book_id:        DbIdSchema,
  locations_json: z.string().min(2).max(2_000_000),
});

export const HighlightColorSchema = z.enum(['yellow', 'green', 'blue', 'pink']);

export const CreateAnnotationSchema = z.object({
  id:            DbIdSchema.optional(), // client-generated (offline mode): creating twice is a no-op
  book_id:       DbIdSchema,
  cfi_range:     z.string().min(1).max(2000),
  quote:         z.string().min(1).max(5000),
  chapter_label: z.string().max(300).nullable().optional(),
  color:         HighlightColorSchema.default('yellow'),
  note:          z.string().max(5000).nullable().optional(),
});

export const CreateBookmarkSchema = z.object({
  book_id:       DbIdSchema,
  cfi:           z.string().min(1).max(2000),
  chapter_label: z.string().max(300).nullable().optional(),
  excerpt:       z.string().max(300).nullable().optional(),
  progress:      z.number().min(0).max(1),
});

export const UpdateAnnotationSchema = z.object({
  color: HighlightColorSchema.optional(),
  note:  z.string().max(5000).nullable().optional(),
});

export const AnnotationNoteFormSchema = z.object({
  note: z.string().trim().max(5000, 'La nota es demasiado larga'),
});

export type AnnotationNoteFormValues = z.infer<typeof AnnotationNoteFormSchema>;

export const ReaderPreferencesSchema = z.object({
  font_scale:  z.number().min(READER_SCALE_MIN).max(READER_SCALE_MAX).optional(),
  font_family: z.enum(READER_FONT_VALUES).optional(),
  line_height: z.number().min(1.3).max(2).optional(),
  justify:     z.boolean().optional(),
  two_pages:   z.boolean().optional(),
  theme:       z.enum(READER_THEME_VALUES).optional(),
});

export type ReaderPreferencesInput = z.infer<typeof ReaderPreferencesSchema>;

// ── Reader phase 2: translation + cards from a passage ───────────────────────

export const TranslationLanguageSchema = z.enum(LANGUAGE_CODES);
export const SourceLanguageSchema = z.union([z.literal(AUTO_DETECT), TranslationLanguageSchema]);

export const TranslateSelectionSchema = z.object({
  book_id: DbIdSchema,
  text:    z.string().trim().min(1).max(5000),
  context: z.string().max(2000).nullable().optional(),
  from:    SourceLanguageSchema,
  to:      TranslationLanguageSchema,
});

export const TranslateFormSchema = z.object({
  from: SourceLanguageSchema,
  to:   TranslationLanguageSchema,
});

export type TranslateFormValues = z.infer<typeof TranslateFormSchema>;

// Dictionary lookup of one selected word (GET /api/dictionary).
export const DictionaryLookupSchema = z.object({
  word: z.string().trim().min(1).max(48).regex(/^[\p{L}\p{M}\p{N}'’-]+$/u, 'A single word is required'),
  lang: z.string().trim().max(35).regex(/^[A-Za-z]{2,3}([-_][A-Za-z0-9]+)*$/).nullable().optional(),
});

export const SuggestBookCardSchema = z.object({
  book_id:       DbIdSchema,
  quote:         z.string().trim().min(1).max(5000),
  context:       z.string().max(2000).nullable().optional(),
  chapter_label: z.string().max(300).nullable().optional(),
  translation:   z.string().max(5000).nullable().optional(),
});

export const CreateBookCardSchema = z.object({
  book_id:       DbIdSchema,
  deck:          z.union([
    z.object({ id: DbIdSchema }),
    z.object({ new_name: z.string().trim().min(1).max(100) }),
  ]),
  front:         z.string().trim().min(1).max(2000),
  back:          z.string().trim().min(1).max(2000),
  annotation_id: DbIdSchema.nullable().optional(),
  selection:     CreateAnnotationSchema.pick({ cfi_range: true, quote: true, chapter_label: true })
    .extend({ color: HighlightColorSchema })
    .nullable()
    .optional(),
}).refine((value) => Boolean(value.annotation_id) || Boolean(value.selection), {
  message: 'A highlight or a selection is required',
});

export const NEW_DECK_VALUE = 'new';

export const BookCardFormSchema = z.object({
  deck_id:       z.string().min(1, 'Choose a deck'),
  new_deck_name: z.string().trim().max(100),
  front:         z.string().trim().min(1, 'Write a question').max(2000),
  back:          z.string().trim().min(1, 'Write an answer').max(2000),
}).refine((value) => value.deck_id !== NEW_DECK_VALUE || value.new_deck_name.length > 0, {
  message: 'Name the new deck',
  path: ['new_deck_name'],
});

export type BookCardFormValues = z.infer<typeof BookCardFormSchema>;

// ── Reader phase 3: internal RAG API (srs-llm-api ⇄ Next.js) ─────────────────

const EmbeddingSchema = z.array(z.number()).length(EMBEDDING_DIMENSIONS);

export const InternalSearchSchema = z.object({
  user_id:     DbIdSchema,
  book_id:     DbIdSchema,
  embedding:   EmbeddingSchema,
  spine_limit: z.number().int().min(0).nullable(),
  limit:       z.number().int().min(1).max(30),
  // Keywords for the full-text half of a hybrid search; without it the search is vector-only.
  query_text:  z.string().trim().max(500).optional(),
});

/** Chunks next to the given ones in the same section ("small-to-big" expansion of retrieved passages). */
export const InternalNeighborsSchema = z.object({
  user_id:     DbIdSchema,
  book_id:     DbIdSchema,
  chunk_ids:   z.array(DbIdSchema).min(1).max(30),
  window:      z.number().int().min(1).max(3),
  spine_limit: z.number().int().min(0).nullable(),
});

/** Passages of a range of sections in reading order (chapter summary, key terms, "so far"). */
export const InternalPassagesSchema = z.object({
  user_id:     DbIdSchema,
  book_id:     DbIdSchema,
  spine_from:  z.number().int().min(0),
  spine_to:    z.number().int().min(0).nullable(),
  spine_limit: z.number().int().min(0).nullable(),
  max_chunks:  z.number().int().min(1).max(60),
});

export const BookIdSchema = DbIdSchema;

export const InternalSectionsQuerySchema = z.object({
  after: z.coerce.number().int().min(-1).default(-1),     // spine_index cursor; -1 = from the start
  limit: z.coerce.number().int().min(1).max(50).default(10),
});

export const InternalChunkSchema = z.object({
  section_id:  DbIdSchema,
  spine_index: z.number().int().min(0),
  chunk_index: z.number().int().min(0),
  text:        z.string().min(1).max(10_000),
  heading:     z.string().max(500).nullish(),
  context:     z.string().max(2_000).nullish(),
  embedding:   EmbeddingSchema,
});

export const InternalChunksSchema = z.object({
  chunks: z.array(InternalChunkSchema).min(1).max(100),
});

export const InternalIndexCompleteSchema = z.object({
  fingerprint: z.string().min(1).max(200),
  chunk_count: z.number().int().min(0).max(100_000),
});

export type InternalChunk = z.infer<typeof InternalChunkSchema>;

// ── Reader phase 3: ask the book (RAG) ───────────────────────────────────────

export const ASK_TASKS = ['question', 'chapter_summary', 'key_terms', 'so_far'] as const;
export type AskTask = (typeof ASK_TASKS)[number];

/** Body of POST /api/books/[id]/ask. The book comes from the path and the user from the session. */
export const AskRequestSchema = z.object({
  question:      z.string().trim().min(1).max(500),
  history:       z.array(z.object({
    role:    z.enum(['user', 'assistant']),
    content: z.string().max(4000),
  })).max(12).default([]),
  scope:         z.enum(['read', 'all']),
  position_href: z.string().max(500).nullable().optional(),
  // Whole-section tasks are answered from the section itself, not from a vector search.
  task:          z.enum(ASK_TASKS).default('question'),
});

export const AskBookFormSchema = z.object({
  question: z.string().trim().min(1, 'Ask something about the book').max(500, 'Keep it under 500 characters'),
});

export type AskBookFormValues = z.infer<typeof AskBookFormSchema>;

// ── Mind maps ────────────────────────────────────────────────────────────────
export const MIND_MAP_MARKDOWN_MAX = 50_000;

export const MindMapTitleSchema = z.string().trim().max(120, 'Keep the title under 120 characters');
export const MindMapMarkdownSchema = z
  .string()
  .trim()
  .min(1, 'Write the outline in Markdown')
  .max(MIND_MAP_MARKDOWN_MAX, 'The outline is too long (50,000 characters max)');

export const CreateMindMapSchema = z.object({
  title:    MindMapTitleSchema.optional(),
  markdown: MindMapMarkdownSchema,
});

export const UpdateMindMapSchema = z.object({
  title:    MindMapTitleSchema.optional(),
  markdown: MindMapMarkdownSchema.optional(),
});

export const MindMapFormSchema = z.object({
  title:    MindMapTitleSchema,
  markdown: MindMapMarkdownSchema,
});

export type MindMapFormValues = z.infer<typeof MindMapFormSchema>;

export const CreateApiTokenSchema = z.object({
  name: z.string().trim().min(1, 'Name the connection').max(60, 'Keep it under 60 characters'),
  access: z.enum(['read', 'write']),
});

export type CreateApiTokenValues = z.infer<typeof CreateApiTokenSchema>;

// ── OAuth consent (MCP connectors) ──────────────────────────────────────────────
export const OAuthAuthorizeParamsSchema = z.object({
  client_id:             z.string().max(200).optional(),
  redirect_uri:          z.string().max(2000).optional(),
  response_type:         z.string().max(50).optional(),
  code_challenge:        z.string().max(200).optional(),
  code_challenge_method: z.string().max(20).optional(),
  scope:                 z.string().max(200).optional(),
  state:                 z.string().max(2000).optional(),
  resource:              z.string().max(2000).optional(),
});

export type OAuthAuthorizeParams = z.infer<typeof OAuthAuthorizeParamsSchema>;

export const OAuthConsentSchema = z.object({
  access: z.enum(['read', 'write']),
});

export type OAuthConsentValues = z.infer<typeof OAuthConsentSchema>;

// ── Canvases (LLM-written HTML explainers) ──────────────────────────────────────
export const CanvasTitleSchema = z
  .string()
  .trim()
  .min(1, 'Give the canvas a title')
  .max(MAX_CANVAS_TITLE_LENGTH, `Keep the title under ${MAX_CANVAS_TITLE_LENGTH} characters`);

export const CanvasHtmlSchema = z
  .string()
  .refine((html) => html.trim().length > 0, 'The HTML file is empty')
  .refine((html) => utf8ByteLength(html) <= MAX_CANVAS_SIZE_BYTES, 'A canvas can be up to 2 MB');

export const CreateCanvasSchema = z.object({
  title:       CanvasTitleSchema.optional(),
  html:        CanvasHtmlSchema,
  description: z.string().trim().max(500).optional(),
  deck_id:     DbIdSchema.optional(),
});

export const RenameCanvasSchema = z.object({ title: CanvasTitleSchema });
export type RenameCanvasValues = z.infer<typeof RenameCanvasSchema>;

/** "Paste HTML" in the Canvases page: for assistants without a connector (e.g. Gemini on the web). */
export const PasteCanvasSchema = z.object({
  title: z.string().trim().max(MAX_CANVAS_TITLE_LENGTH, `Keep the title under ${MAX_CANVAS_TITLE_LENGTH} characters`),
  html:  CanvasHtmlSchema,
});
export type PasteCanvasValues = z.infer<typeof PasteCanvasSchema>;
