'use client';

import {
  createPreferenceSaver,
  type PreferenceSaveOutcome,
  type PreferenceSaveStatus,
} from '@/components/reader/preference-saver';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useTheme } from 'next-themes';
import { toast } from 'sonner';
import {
  ALargeSmall,
  ArrowLeft,
  Bookmark,
  ChevronLeft,
  ChevronRight,
  Highlighter,
  List,
  Maximize,
  Minimize,
  Sparkles,
} from 'lucide-react';

import { cn } from '@/lib/utils';
import type { ReaderBook } from '@/lib/services/book-service';
import type { BookAnnotation } from '@/lib/services/annotation-service';
import type { BookBookmark } from '@/lib/services/bookmark-service';
import type { ReaderPreferences } from '@/lib/services/reader-preferences-service';
import {
  createAnnotationOrQueue,
  createBookmarkOrQueue,
  deleteAnnotationOrQueue,
  deleteBookmarkOrQueue,
  saveLocationsOrQueue,
  savePreferencesOrQueue,
  saveProgressOrQueue,
  updateAnnotationOrQueue,
} from '@/lib/offline/persistence';
import { isBookDownloaded, readBook } from '@/lib/offline/book-files';
import { subscribe as subscribeToSync, type SyncResult } from '@/lib/offline/sync';
import { useOnlineStatus } from '@/lib/offline/use-online-status';
import { Button } from '@/components/ui/button';
import { MasteryThread } from '@/components/primitives/mastery-thread';
import { buildReaderCss, readReaderTokens, type HighlightColor, type ReaderTokens } from '@/components/reader/reader-theme';
import { isTexturedReaderTheme } from '@/lib/reader-options';
import {
  fetchBookFile,
  useEpubReader,
  type ReaderLocation,
  type TextSelection,
  type ViewportRect,
} from '@/components/reader/use-epub-reader';
import { useFullscreen } from '@/components/reader/use-fullscreen';
import { SelectionToolbar } from '@/components/reader/selection-toolbar';
import { AnnotationNoteDialog } from '@/components/reader/annotation-note-dialog';
import { AnnotationsSheet } from '@/components/reader/annotations-sheet';
import { TocSheet } from '@/components/reader/toc-sheet';
import { ReaderSettingsSheet } from '@/components/reader/reader-settings-sheet';
import { LookupPanel, type LookupPlacement } from '@/components/reader/lookup-panel';
import { lookupWord } from '@/components/reader/reader-gestures';
import { AskPanel } from '@/components/reader/ask-panel';
import { CreateCardDialog, type CardDraftSource } from '@/components/reader/create-card-dialog';
import type { BookDeckOptions, CreatedBookCard } from '@/lib/services/book-card-service';
import { AUTO_DETECT, toLanguageCode, type LanguageCode } from '@/lib/translation/languages';
import type { TranslateFormValues } from '@/lib/validations';

const PROGRESS_DEBOUNCE_MS = 2000;
const PREFS_DEBOUNCE_MS = 600;

interface ReaderProps {
  book: ReaderBook;
  initialAnnotations: BookAnnotation[];
  initialBookmarks: BookBookmark[];
  initialPreferences: ReaderPreferences;
  initialDeckOptions: BookDeckOptions;
  startCfi: string | null;
  /** Where the back button goes. Defaults to the library (or the downloads page while offline). */
  backHref?: string;
}

type Panel = 'toc' | 'notes' | 'settings' | 'ask' | null;

/** The non-modal lookup card: a word's dictionary entry and/or a translation. */
interface Lookup {
  source: CardDraftSource;
  word: string | null;
  autoTranslate: boolean;
  placement: LookupPlacement;
}

/**
 * Puts the lookup card in the half (phones) or side (wider screens) away from the text it is about —
 * and on the left while the Ask panel is docked on the right, so it never covers the chat.
 */
function placementFor(rect: ViewportRect, askOpen: boolean): LookupPlacement {
  return {
    vertical: rect.top + (rect.bottom - rect.top) / 2 > window.innerHeight / 2 ? 'top' : 'bottom',
    side: askOpen || rect.left + rect.width / 2 > window.innerWidth / 2 ? 'left' : 'right',
  };
}

/** Last pair for this book, else the reader's own language (or Spanish/English). */
function initialTranslatePair(book: ReaderBook): TranslateFormValues {
  const bookLanguage = toLanguageCode(book.language);
  const browser = typeof navigator === 'undefined' ? null : toLanguageCode(navigator.language);
  const fallback: LanguageCode = browser && browser !== bookLanguage ? browser : bookLanguage === 'es' ? 'en' : 'es';
  return {
    from: toLanguageCode(book.translate_from) ?? AUTO_DETECT,
    to: toLanguageCode(book.translate_to) ?? fallback,
  };
}

/** What a translation or a card is made from: a live selection or a saved highlight. */
function sourceFromSelection(selection: TextSelection, chapter: string | null): CardDraftSource {
  return {
    quote: selection.text.slice(0, 5000),
    context: selection.context,
    chapterLabel: chapter,
    annotationId: null,
    selection: { cfi_range: selection.cfiRange, quote: selection.text.slice(0, 5000), chapter_label: chapter, color: 'yellow' },
    translation: null,
  };
}

function logOfflineError(context: string): (error: unknown) => void {
  return (error) => console.warn(`[reader] ${context}`, error);
}

/** The downloaded copy when there is one (opens at once, also online), else the server. */
async function loadBookBytes(bookId: string): Promise<ArrayBuffer> {
  try {
    if (await isBookDownloaded(bookId)) return await readBook(bookId);
  } catch (error) {
    console.warn('[reader] could not read the downloaded book, loading it from the server', error);
  }
  return fetchBookFile(bookId);
}

function sourceFromAnnotation(annotation: BookAnnotation): CardDraftSource {
  return {
    quote: annotation.quote,
    context: null,
    chapterLabel: annotation.chapter_label,
    annotationId: annotation.id,
    selection: null,
    translation: null,
  };
}

export function Reader({
  book,
  initialAnnotations,
  initialBookmarks,
  initialPreferences,
  initialDeckOptions,
  startCfi,
  backHref,
}: ReaderProps): React.JSX.Element {
  const { resolvedTheme } = useTheme();
  const online = useOnlineStatus();
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const [turnOverlay, setTurnOverlay] = useState<HTMLDivElement | null>(null);
  const [preferences, setPreferences] = useState(initialPreferences);
  const [preferenceSaveStatus, setPreferenceSaveStatus] = useState<PreferenceSaveStatus>('saved');
  const [preferenceSaver] = useState(() => createPreferenceSaver(
    async (next): Promise<PreferenceSaveOutcome> => {
      const result = await savePreferencesOrQueue(next);
      return result.ok ? !result.value.error : 'queued'; // queued: kept on the device, syncs later
    },
    setPreferenceSaveStatus,
    PREFS_DEBOUNCE_MS
  ));
  const [annotations, setAnnotations] = useState(initialAnnotations);
  const [bookmarks, setBookmarks] = useState(initialBookmarks);
  const [bookmarkPending, setBookmarkPending] = useState(false);
  const [tokens, setTokens] = useState<ReaderTokens | null>(null);
  const [origin] = useState(() => (typeof window === 'undefined' ? '' : window.location.origin));
  const [location, setLocation] = useState<ReaderLocation | null>(null);
  const [chromeVisible, setChromeVisible] = useState(true);
  const [panel, setPanel] = useState<Panel>(null);
  const [selection, setSelection] = useState<TextSelection | null>(null);
  const [activeHighlight, setActiveHighlight] = useState<{ id: string; rect: ViewportRect } | null>(null);
  const [noteTarget, setNoteTarget] = useState<BookAnnotation | null>(null);
  const [lookup, setLookup] = useState<Lookup | null>(null);
  const [cardDraft, setCardDraft] = useState<CardDraftSource | null>(null);
  const [deckOptions, setDeckOptions] = useState(initialDeckOptions);
  const [translatePair, setTranslatePair] = useState(() => initialTranslatePair(book));
  // Read from callbacks that the epub.js rendition holds on to.
  const chapterRef = useRef<string | null>(null);
  const lastCfiRef = useRef<string | null>(null);
  const lookupOpen = useRef(false);
  const askOpen = useRef(false);
  useEffect(() => {
    lookupOpen.current = lookup !== null;
    askOpen.current = panel === 'ask';
  }, [lookup, panel]);

  // ── Theme: <html data-reader-theme> re-points tokens for the whole page
  // (including portalled sheets) while the reader is mounted.
  useEffect(() => {
    const root = document.documentElement;
    if (preferences.theme === 'auto') delete root.dataset.readerTheme;
    else root.dataset.readerTheme = preferences.theme;
    // Read the resolved tokens once the attribute has been applied.
    // (A timeout, not rAF: rAF is paused in background tabs.)
    const timer = window.setTimeout(() => setTokens(readReaderTokens()), 0);
    return () => window.clearTimeout(timer);
  }, [preferences.theme, resolvedTheme]);

  useEffect(() => () => void delete document.documentElement.dataset.readerTheme, []);

  // Mobile browsers tint their own bars with theme-color: match the page so the
  // only thing around the text is the reader background (pure black in Dark).
  useEffect(() => {
    if (!tokens) return;
    let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    const created = !meta;
    if (!meta) {
      meta = document.createElement('meta');
      meta.name = 'theme-color';
      document.head.appendChild(meta);
    }
    const previous = meta.content;
    meta.content = tokens.background;
    const tag = meta;
    return () => {
      if (created) tag.remove();
      else tag.content = previous;
    };
  }, [tokens]);

  const css = useMemo(
    () => (tokens ? buildReaderCss(tokens, preferences, origin) : ''),
    [tokens, preferences, origin]
  );

  // ── Persistence (debounced) ─────────────────────────────────────────────
  const progressTimer = useRef<number | undefined>(undefined);

  const handleRelocated = useCallback(
    (next: ReaderLocation) => {
      setLocation(next);
      setActiveHighlight(null);
      chapterRef.current = next.chapter;
      // A new page closes the lookup card (layout re-anchoring reports the same position and keeps it).
      if (lastCfiRef.current !== null && lastCfiRef.current !== next.cfi) setLookup(null);
      lastCfiRef.current = next.cfi;
      window.clearTimeout(progressTimer.current);
      progressTimer.current = window.setTimeout(() => {
        saveProgressOrQueue({ book_id: book.id, cfi: next.cfi, progress: next.progress }).catch(
          logOfflineError('could not save the reading position')
        );
      }, PROGRESS_DEBOUNCE_MS);
    },
    [book.id]
  );

  const handlePreferences = useCallback((next: ReaderPreferences): void => {
    setPreferences(next);
    preferenceSaver.schedule(next);
  }, [preferenceSaver]);

  useEffect(() => {
    const flush = (): void => { void preferenceSaver.flush(); };
    const onVisibility = (): void => { if (document.visibilityState === 'hidden') flush(); };
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearTimeout(progressTimer.current);
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', onVisibility);
      flush();
    };
  }, [preferenceSaver]);

  // A settled single-word selection opens the lookup card right away (like Kindle): the AI translation
  // starts at once (only a translation-cache miss counts against the daily cap), with the dictionary below.
  const handleSelect = useCallback((next: TextSelection | null) => {
    setSelection(next);
    if (!next) return; // the card stays until it is closed, the page turns or another selection replaces it
    setActiveHighlight(null);
    // Translation and the dictionary both need the server: offline a word gets the toolbar only.
    const word = navigator.onLine ? lookupWord(next.text) : null;
    setLookup(
      word
        ? {
            source: sourceFromSelection(next, chapterRef.current),
            word,
            autoTranslate: true,
            placement: placementFor(next.rect, askOpen.current),
          }
        : null
    );
  }, []);

  const handleHighlightClick = useCallback((id: string, rect: ViewportRect) => {
    setSelection(null);
    setActiveHighlight({ id, rect });
  }, []);

  // A tap on the page first closes the lookup card, like tapping outside a popover.
  const toggleChrome = useCallback(() => {
    if (lookupOpen.current) setLookup(null);
    else setChromeVisible((visible) => !visible);
  }, []);

  // ── Fullscreen: entering it hides the chrome (tap the centre to bring it back).
  const fullscreen = useFullscreen(useCallback((active: boolean) => setChromeVisible(!active), []));
  const { support: fullscreenSupport, toggle: toggleFullscreenApi } = fullscreen;
  const toggleFullscreen = useCallback(() => {
    if (fullscreenSupport === 'api') toggleFullscreenApi();
    else if (fullscreenSupport === 'install') {
      toast.info('Full screen on iPhone', {
        description: 'Tap Share → Add to Home Screen, then open NeuroCards from the icon to read without browser bars.',
        duration: 8000,
      });
    }
  }, [fullscreenSupport, toggleFullscreenApi]);

  const handleLocationsGenerated = useCallback(
    (json: string) => {
      saveLocationsOrQueue({ book_id: book.id, locations_json: json }).catch(
        logOfflineError('could not save the page locations')
      );
    },
    [book.id]
  );

  const loadBook = useCallback(() => loadBookBytes(book.id), [book.id]);

  const reader = useEpubReader({
    bookId: book.id,
    loadBook,
    initialCfi: startCfi ?? book.last_cfi,
    locationsJson: book.locations_json,
    language: book.language,
    css,
    twoPages: preferences.two_pages,
    container: css ? container : null, // wait for tokens so the first page is styled
    turnOverlay,
    onRelocated: handleRelocated,
    onSelect: handleSelect,
    onHighlightClick: handleHighlightClick,
    onToggleChrome: toggleChrome,
    onToggleFullscreen: toggleFullscreen,
    onEscape: () => {
      if (panel || lookup || noteTarget || cardDraft || selection || activeHighlight) return;
      setChromeVisible(true);
    },
    onLocationsGenerated: handleLocationsGenerated,
  });

  const { status, renderHighlights } = reader;
  useEffect(() => {
    if (status === 'ready' && tokens) renderHighlights(annotations, tokens);
  }, [status, tokens, annotations, renderHighlights]);

  // ── Annotation actions ──────────────────────────────────────────────────
  // Ids are generated here, so a highlight saved offline keeps the same id once it syncs.
  const createHighlight = async (color: HighlightColor): Promise<BookAnnotation | null> => {
    if (!selection) return null;
    const input = {
      id: crypto.randomUUID(),
      book_id: book.id,
      cfi_range: selection.cfiRange,
      quote: selection.text.slice(0, 5000),
      chapter_label: location?.chapter ?? null,
      color,
    };
    const result = await createAnnotationOrQueue(input);
    reader.clearSelection();
    setSelection(null);
    let created: BookAnnotation;
    if (result.ok) {
      if (!result.value.data) {
        toast.error(result.value.error?.message ?? 'Could not save highlight');
        return null;
      }
      created = result.value.data;
    } else {
      const now = new Date();
      created = { ...input, user_id: '', note: null, created_at: now, updated_at: now };
    }
    setAnnotations((current) => [...current.filter((item) => item.id !== created.id), created]);
    return created;
  };

  const patchAnnotation = async (id: string, patch: { color?: HighlightColor; note?: string | null }): Promise<void> => {
    const result = await updateAnnotationOrQueue({ id, book_id: book.id, patch });
    if (result.ok && !result.value.data) {
      toast.error(result.value.error?.message ?? 'Could not update highlight');
      return;
    }
    const updatedAt = new Date();
    setAnnotations((current) =>
      current.map((item) => {
        if (item.id !== id) return item;
        return result.ok && result.value.data ? result.value.data : { ...item, ...patch, updated_at: updatedAt };
      })
    );
  };

  const removeAnnotation = async (id: string): Promise<void> => {
    const previous = annotations;
    setAnnotations((current) => current.filter((item) => item.id !== id));
    setActiveHighlight(null);
    const result = await deleteAnnotationOrQueue({ id, book_id: book.id });
    if (result.ok && result.value.error) {
      setAnnotations(previous);
      toast.error(result.value.error.message);
    }
  };

  // Preferences kept on the device read as synced once a later sync has emptied the outbox.
  const preferencesQueuedAt = useRef<string | null>(null);
  useEffect(() => {
    preferencesQueuedAt.current = preferenceSaveStatus === 'queued' ? new Date().toISOString() : null;
  }, [preferenceSaveStatus]);
  useEffect(
    () =>
      subscribeToSync((state) => {
        const queuedAt = preferencesQueuedAt.current;
        const finishedAt = state.lastResult?.finished_at;
        if (queuedAt && finishedAt && finishedAt >= queuedAt && state.pending === 0 && !state.syncing) {
          setPreferenceSaveStatus((current) => (current === 'queued' ? 'saved' : current));
        }
      }),
    []
  );

  // Bookmarks saved offline get their server id when the outbox syncs: swap local_id → id.
  useEffect(() => {
    let seen: SyncResult | null = null;
    return subscribeToSync((state) => {
      const result = state.lastResult;
      if (!result || result === seen) return;
      seen = result;
      const swaps = new Map(
        result.bookmark_ids.filter((item) => item.book_id === book.id).map((item) => [item.local_id, item.id])
      );
      if (swaps.size === 0) return;
      setBookmarks((current) =>
        current.map((item) => {
          const id = swaps.get(item.id);
          return id ? { ...item, id } : item;
        })
      );
    });
  }, [book.id]);

  // ── Bookmarks: one per page; the button toggles the bookmark of the page on screen.
  const pageBookmark = location ? bookmarks.find((item) => reader.isOnPage(item.cfi, location)) ?? null : null;

  const removeBookmark = async (bookmark: BookBookmark): Promise<void> => {
    setBookmarks((current) => current.filter((item) => item.id !== bookmark.id));
    const result = await deleteBookmarkOrQueue({ id: bookmark.id, book_id: book.id });
    if (result.ok && result.value.error) {
      setBookmarks((current) => [...current, bookmark]);
      toast.error(result.value.error.message);
    }
  };

  const toggleBookmark = async (): Promise<void> => {
    if (!location || bookmarkPending) return;
    if (pageBookmark) {
      await removeBookmark(pageBookmark);
      return;
    }
    setBookmarkPending(true);
    // Bookmark ids come from the server: one saved offline uses local_id until it syncs (see below).
    const input = {
      local_id: crypto.randomUUID(),
      book_id: book.id,
      cfi: location.cfi,
      chapter_label: location.chapter,
      excerpt: reader.pageExcerpt(),
      progress: location.progress,
    };
    const result = await createBookmarkOrQueue(input).finally(() => setBookmarkPending(false));
    let created: BookBookmark;
    if (result.ok) {
      if (!result.value.data) {
        toast.error(result.value.error?.message ?? 'Could not add bookmark');
        return;
      }
      created = result.value.data;
    } else {
      const { local_id: id, ...rest } = input;
      created = { ...rest, id, user_id: '', created_at: new Date() };
    }
    setBookmarks((current) => [...current.filter((item) => item.id !== created.id), created]);
  };

  const copyText = async (text: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success('Copied');
    } catch {
      toast.error('Could not copy');
    }
    reader.clearSelection();
    setSelection(null);
    setActiveHighlight(null);
  };

  const dismissSelection = (): void => {
    reader.clearSelection();
    setSelection(null);
    setActiveHighlight(null);
  };

  const openTranslate = (source: CardDraftSource, rect: ViewportRect): void => {
    dismissSelection();
    setLookup({ source, word: lookupWord(source.quote), autoTranslate: true, placement: placementFor(rect, panel === 'ask') });
  };

  const closeLookup = useCallback(() => setLookup(null), []);
  const closeAsk = useCallback(() => setPanel(null), []);

  const turnPage = (direction: 1 | -1): void => {
    setLookup(null);
    if (direction === 1) reader.next();
    else reader.prev();
  };

  const openCard = (source: CardDraftSource): void => {
    dismissSelection();
    setCardDraft(source);
  };

  const handleCardCreated = (created: CreatedBookCard): void => {
    const { annotation, deck } = created;
    if (annotation) setAnnotations((current) => [...current, annotation]);
    setDeckOptions((current) => ({
      decks: current.decks.some((item) => item.id === deck.id)
        ? current.decks
        : [...current.decks, deck].sort((a, b) => a.name.localeCompare(b.name)),
      default_deck_id: deck.id,
    }));
    toast.success(`Card added to ${deck.name}`);
  };

  const active = activeHighlight ? annotations.find((item) => item.id === activeHighlight.id) ?? null : null;

  const navigate = (target: string): void => {
    reader.display(target);
    setPanel(null);
  };

  const pageLabel =
    location?.page && location.totalPages
      ? `${location.page} of ${location.totalPages}`
      : location
        ? `${Math.round(location.progress * 100)}%`
        : '';

  const showFullscreenButton = fullscreen.support === 'api' || fullscreen.support === 'install';
  const pillGroup = 'flex items-center gap-0.5 rounded-full bg-card p-1 shadow-ambient';
  const pillButton = 'size-11 rounded-full sm:size-9';

  return (
    <div className="fixed inset-0 flex flex-col bg-background text-on-surface reader-paper-surface">
      {isTexturedReaderTheme(preferences.theme) && (
        <div
          aria-hidden="true"
          data-testid="paper-vignette"
          data-spread={preferences.two_pages ? 'true' : undefined}
          className="reader-paper-vignette pointer-events-none absolute inset-0 z-[5]"
        />
      )}
      {/* Top bar — its own row above the page, so it never covers the text. Hiding the chrome only fades
          it: the row keeps its height, so toggling never re-paginates. */}
      <header
        inert={!chromeVisible}
        data-testid="reader-header"
        className={cn(
          // gap-1/px-2 on phones: seven 44 px pills fit in 360 px.
          'relative z-10 grid h-14 shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-1 px-2 transition-opacity duration-200 sm:h-16 sm:gap-3 sm:px-5',
          chromeVisible ? 'opacity-100' : 'pointer-events-none opacity-0'
        )}
      >
        <div className={cn(pillGroup, 'justify-self-start')}>
          <Button
            variant="ghost"
            size="icon"
            className={pillButton}
            aria-label="Back to library"
            nativeButton={false}
            render={<Link href={backHref ?? (online ? '/library' : '/offline')} />}
          >
            <ArrowLeft />
          </Button>
          <Button variant="ghost" size="icon" className={pillButton} aria-label="Contents" onClick={() => setPanel('toc')}>
            <List />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className={pillButton}
            aria-label="Highlights, notes and bookmarks"
            onClick={() => setPanel('notes')}
          >
            <Highlighter />
          </Button>
        </div>
        {/* Seven 44 px pills leave no room for the title on a phone. */}
        <div className={cn('min-w-0 max-w-[40vw] text-center sm:max-w-md', showFullscreenButton && 'max-sm:invisible max-sm:w-0')}>
          <p className="truncate text-body-sm font-semibold text-on-surface">{book.title}</p>
          {location?.chapter && (
            <p className="hidden truncate text-body-sm text-on-surface-variant sm:block">{location.chapter}</p>
          )}
        </div>
        <div className={cn(pillGroup, 'justify-self-end')}>
          <Button
            variant="ghost"
            size="icon"
            className={pillButton}
            aria-label={pageBookmark ? 'Remove bookmark' : 'Bookmark this page'}
            aria-pressed={pageBookmark !== null}
            disabled={!location || bookmarkPending}
            onClick={() => void toggleBookmark()}
          >
            <Bookmark className={cn(pageBookmark && 'fill-primary text-primary')} />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className={cn(pillButton, 'sm:w-auto sm:gap-1.5 sm:px-3', panel === 'ask' && 'bg-reader-translation text-on-reader-translation')}
            aria-label="Ask this book"
            aria-pressed={panel === 'ask'}
            onClick={() => setPanel((current) => (current === 'ask' ? null : 'ask'))}
          >
            <Sparkles />
            <span aria-hidden className="text-body-sm font-semibold max-sm:hidden">
              Ask
            </span>
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className={pillButton}
            aria-label="Reading settings"
            onClick={() => setPanel('settings')}
          >
            <ALargeSmall />
          </Button>
          {showFullscreenButton && (
            <Button
              variant="ghost"
              size="icon"
              className={pillButton}
              aria-label={fullscreen.active ? 'Exit full screen' : 'Full screen'}
              aria-pressed={fullscreen.active}
              onClick={toggleFullscreen}
            >
              {fullscreen.active ? <Minimize /> : <Maximize />}
            </Button>
          )}
        </div>
      </header>

      {/* The page stays marked while the chrome is hidden, like a ribbon (in the empty top row). */}
      {pageBookmark && !chromeVisible && (
        <Bookmark aria-hidden className="pointer-events-none absolute right-1 top-0 size-5 fill-primary text-primary pointer-fine:right-10" />
      )}

      {/* Book (with its footer) and, when open, the Ask panel: beside it from md, full screen over it below md.
          Docking shrinks the book, which re-paginates in place (see remeasure in use-epub-reader). */}
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {/* Page. Only the side margins (and swipes) turn pages: a tap on the text never does, so
              selecting a word near the edge can't flip the page. Touch screens get narrow 24 px margins
              (swipes are the main way to turn) so the text uses most of the width. */}
          <main className="relative flex min-h-0 flex-1 items-stretch">
            <button
              type="button"
              aria-label="Previous page"
              data-testid="page-prev"
              onClick={() => turnPage(-1)}
              disabled={location?.atStart}
              className="group flex w-6 shrink-0 items-center justify-center text-on-surface-variant disabled:invisible pointer-fine:w-14 pointer-fine:lg:w-16"
            >
              <ChevronLeft className="size-6 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" />
            </button>
            <div className="relative min-w-0 flex-1 overflow-hidden py-2">
              <div ref={setContainer} className={cn('h-full w-full', status !== 'ready' && 'invisible')} />
              <div
                ref={setTurnOverlay}
                aria-hidden="true"
                data-testid="page-turn-overlay"
                className="pointer-events-none absolute inset-0 z-[2] overflow-hidden opacity-0"
              >
                <div
                  data-slot="page-turn-shade"
                  className="reader-turn-shade absolute inset-y-0 left-0 w-full opacity-0"
                />
                <div
                  data-slot="page-turn-shadow"
                  className="reader-turn-shadow absolute inset-y-0 left-0 w-12 opacity-0"
                />
              </div>
              {status !== 'ready' && (
                <div className="absolute inset-0 flex items-center justify-center">
                  <p className="text-body-md text-on-surface-variant">
                    {status === 'error' ? 'This book could not be opened.' : 'Opening book…'}
                  </p>
                </div>
              )}
            </div>
            <button
              type="button"
              aria-label="Next page"
              data-testid="page-next"
              onClick={() => turnPage(1)}
              disabled={location?.atEnd}
              className="group flex w-6 shrink-0 items-center justify-center text-on-surface-variant disabled:invisible pointer-fine:w-14 pointer-fine:lg:w-16"
            >
              <ChevronRight className="size-6 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" />
            </button>
          </main>

          {/* Footer — page position, like Apple Books */}
          <footer className="flex min-h-8 shrink-0 pb-[env(safe-area-inset-bottom)] flex-col items-center justify-center gap-1 px-4">
            <p className="text-body-sm tabular text-on-surface-variant" aria-live="polite" data-testid="page-label">
              {pageLabel}
            </p>
            <MasteryThread
              value={Math.round((location?.progress ?? 0) * 100)}
              tone="primary"
              animate={false}
              className={cn('w-24 transition-opacity', chromeVisible ? 'opacity-100' : 'opacity-0')}
            />
          </footer>
        </div>

        <AskPanel
          open={panel === 'ask'}
          onClose={closeAsk}
          bookId={book.id}
          positionHref={location?.href ?? null}
          onOpenSource={(source) => void reader.goToPassage(source.href, source.locator)}
          className="shrink-0 md:w-96 lg:w-md"
          offline={!online}
        />
      </div>

      {selection && (
        <SelectionToolbar
          rect={selection.rect}
          onColor={(color) => void createHighlight(color)}
          onTranslate={() => openTranslate(sourceFromSelection(selection, location?.chapter ?? null), selection.rect)}
          onCard={() => openCard(sourceFromSelection(selection, location?.chapter ?? null))}
          onNote={async () => {
            const created = await createHighlight('yellow');
            if (created) setNoteTarget(created);
          }}
          onCopy={() => void copyText(selection.text)}
          offline={!online}
        />
      )}

      {active && activeHighlight && (
        <SelectionToolbar
          rect={activeHighlight.rect}
          activeColor={active.color}
          onColor={(color) => {
            setActiveHighlight(null);
            void patchAnnotation(active.id, { color });
          }}
          onTranslate={() => openTranslate(sourceFromAnnotation(active), activeHighlight.rect)}
          onCard={() => openCard(sourceFromAnnotation(active))}
          onNote={() => {
            setActiveHighlight(null);
            setNoteTarget(active);
          }}
          onCopy={() => void copyText(active.quote)}
          onDelete={() => void removeAnnotation(active.id)}
          offline={!online}
        />
      )}

      {noteTarget && (
        <AnnotationNoteDialog
          quote={noteTarget.quote}
          initialNote={noteTarget.note}
          onSave={(note) => patchAnnotation(noteTarget.id, { note: note || null })}
          onClose={() => setNoteTarget(null)}
        />
      )}

      {cardDraft && (
        <CreateCardDialog
          bookId={book.id}
          bookTitle={book.title}
          source={cardDraft}
          deckOptions={deckOptions}
          onCreated={handleCardCreated}
          onClose={() => setCardDraft(null)}
          offline={!online}
        />
      )}

      {/* Translation and the dictionary need the server: the card closes while offline. */}
      {lookup && online && (
        <LookupPanel
          bookId={book.id}
          bookLanguage={book.language}
          passage={{ text: lookup.source.quote, context: lookup.source.context }}
          word={lookup.word}
          autoTranslate={lookup.autoTranslate}
          placement={lookup.placement}
          pair={translatePair}
          onPairChange={setTranslatePair}
          onCreateCard={(translation) => {
            dismissSelection();
            setLookup(null);
            setCardDraft({ ...lookup.source, translation });
          }}
          onClose={closeLookup}
        />
      )}

      <TocSheet
        open={panel === 'toc'}
        onOpenChange={(open) => setPanel(open ? 'toc' : null)}
        toc={reader.toc}
        currentChapter={location?.chapter ?? null}
        onNavigate={navigate}
      />
      <AnnotationsSheet
        open={panel === 'notes'}
        onOpenChange={(open) => setPanel(open ? 'notes' : null)}
        annotations={annotations}
        bookmarks={bookmarks}
        onNavigate={navigate}
        onDeleteBookmark={(bookmark) => void removeBookmark(bookmark)}
        onEditNote={(annotation) => {
          setPanel(null);
          setNoteTarget(annotation);
        }}
        onDelete={(annotation) => void removeAnnotation(annotation.id)}
      />
      <ReaderSettingsSheet
        open={panel === 'settings'}
        onOpenChange={(open) => {
          setPanel(open ? 'settings' : null);
          if (!open) void preferenceSaver.flush();
        }}
        preferences={preferences}
        onChange={handlePreferences}
        previewCss={css}
        saveStatus={preferenceSaveStatus}
        onRetry={() => { void preferenceSaver.retry(); }}
        onStartReading={() => {
          void preferenceSaver.flush();
          setPanel(null);
          setChromeVisible(false);
          window.setTimeout(() => container?.querySelector('iframe')?.focus(), 250);
        }}
      />
    </div>
  );
}
