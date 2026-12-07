# Connect an AI assistant to NeuroCards (MCP)

Server URL: `https://<your-deployment>/api/mcp` (production: `https://spaced-repetition-app-roan.vercel.app/api/mcp`).
Every client below signs in with OAuth: paste the URL, sign in to NeuroCards, choose **Read only** or
**Read & write**, press **Allow**. Connected apps are listed (and revoked) in Settings → AI assistants.

| Client | How |
|---|---|
| claude.ai / Claude Desktop | Settings → Connectors → Add custom connector → paste the URL → Connect. |
| ChatGPT | Settings → Apps & Connectors → Advanced → Developer mode on. Create → paste the URL → Authentication: OAuth. |
| Claude Code | `claude mcp add --transport http neurocards <url>`, then `/mcp` → Authenticate. |
| Gemini CLI | `~/.gemini/settings.json`: `{"mcpServers":{"neurocards":{"httpUrl":"<url>"}}}`, then `/mcp auth neurocards`. |
| Gemini web | No custom connectors: ask for the canvas, copy the code, Mind maps → Canvases → **Paste HTML**. |
| MCP Inspector | `npx @modelcontextprotocol/inspector`, transport Streamable HTTP, the URL, OAuth flow. |

**Without OAuth** (scripts, clients that cannot open a browser): create a personal token in Settings → AI assistants
and send `Authorization: Bearer nck_…` (Claude Code: `--header "Authorization: Bearer nck_…"`; Gemini CLI: `"headers"`).
`/api/mcp/<token>` still works for URL-only clients but is legacy: the URL is a password.

## What the assistant can do

- Decks and cards: list, search across decks, create (duplicates skipped), edit, bulk edit, move, tags.
- Canvases (interactive HTML explainers) and mind maps: create, read, update.
- Delete decks, cards, canvases and mind maps in **two steps**: the assistant shows a preview and needs your explicit
  yes. Every deletion can be undone for 7 days ("undo that deletion").
- Study by chat (`quiz_me` prompt): your ratings update the real FSRS schedule.
- Cards from your book highlights (kept linked to the passage), reminder programs, exam rubrics.

Prompts (Claude Code `/mcp__neurocards__…`, claude.ai "+" menu, Gemini CLI slash commands): `make_flashcards`,
`cards_from_text`, `explain_with_canvas`, `canvas_with_cards`, `mind_map`, `improve_deck`, `quiz_me`,
`cards_from_highlights`, `study_plan`.

## Limits

60 changes per minute per connection · 50 cards per call · canvas ≤ 2 MB (aim for ≤ 150 KB) · 200 canvases per user.
Writes made by assistants are listed in Settings → AI assistants → Recent activity.

## Production checklist

1. `AUTH_URL` is exactly the public origin (no trailing slash): it is the OAuth issuer and the MCP resource.
2. Migrations `0025`–`0027` applied (`npx drizzle-kit migrate`).
3. New client redirect hosts: add them to `MCP_OAUTH_EXTRA_REDIRECT_HOSTS` (comma separated) instead of a deploy.
