/** Absolute links into the app, returned by tools so the assistant can share them. */
export interface Links {
  origin: string;
  decks(): string;
  deck(id: string): string;
  study(deckId: string): string;
  mindMap(id: string): string;
  canvases(): string;
  canvas(id: string): string;
  settings(): string;
}

export function buildLinks(origin: string): Links {
  const base = origin.replace(/\/+$/, '');
  return {
    origin: base,
    decks: () => `${base}/decks`,
    deck: (id) => `${base}/decks/${id}`,
    study: (deckId) => `${base}/study/${deckId}`,
    mindMap: (id) => `${base}/mind-maps/${id}`,
    canvases: () => `${base}/mind-maps/canvases`,
    canvas: (id) => `${base}/mind-maps/canvases/${id}`,
    settings: () => `${base}/settings`,
  };
}

/** The public origin for links: AUTH_URL / NEXTAUTH_URL in production, else the request's own origin. */
export function publicOrigin(request: Request): string {
  const configured = process.env.AUTH_URL ?? process.env.NEXTAUTH_URL ?? new URL(request.url).origin;
  return configured.replace(/\/+$/, '');
}
