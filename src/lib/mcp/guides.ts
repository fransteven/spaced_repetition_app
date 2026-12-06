import { CANVAS_RULES } from '@/lib/canvases/guide';

/**
 * Writing guides for the assistant. One source for tool descriptions, the get_guide tool, the
 * neurocards://guides/* resources and the prompts (ChatGPT reads neither prompts nor resources,
 * so get_guide is how it sees them).
 */

export const CARD_GUIDE = `How to write flashcards:
- One fact or idea per card. Split lists, steps and comparisons into several cards.
- "front" is only the question or cue, in plain words. No headings, numbering, emojis or labels like "FLASHCARD 1" or "Question:".
- Give the front just enough context to make the answer unambiguous (e.g. "AWS S3: …").
- "back" is the answer, short enough to recall (usually 1–4 sentences or a short list). Markdown is allowed; a short example helps.
- Prefer "why" and "how" questions over yes/no ones. Each card must make sense on its own.
- Put the topic in "tags" as short lowercase words (e.g. ["aws", "ec2"]), not in the text.
- Before adding cards to an existing deck, look for duplicates with search_cards or list_cards.`;

export const MIND_MAP_GUIDE = `Write the map as a Markdown outline:
- exactly one "# " heading = the central topic
- "## " headings = main branches, "### " = sub-branches
- nested "- " bullets (indent 2 spaces per level) = details under a heading
Keep every node short (a keyword or a phrase of at most ~12 words); put one idea per node.
Aim for 3–7 main branches and 2–6 children per node. Inline formatting is stripped. Max 1000 nodes.`;

export const CANVAS_GUIDE = `A canvas is ONE self-contained HTML file that NeuroCards shows in a sandboxed frame (no network, no access to the app):
${CANVAS_RULES.map((rule) => `- ${rule}`).join('\n')}
- Make it interactive when that helps understanding: steps, sliders, toggles, small quizzes, animated diagrams.
- To change a canvas, read it with get_canvas (include_html: true) and send the complete new file to update_canvas.`;

export const FSRS_GUIDE = `NeuroCards schedules reviews with FSRS 4.5:
- Each card has a state: new → learning → review, and relearning after a lapse.
- Stability = days until the chance of recalling the card drops to 90%. Difficulty goes from 1 to 10.
- Ratings: again (forgot), hard (recalled with effort), good (recalled), easy (instant). The next due date comes from the rating; nobody sets dates by hand.
- A study session shows due learning/relearning cards first, then due review cards from weakest to strongest, then up to 20 new cards.
- Reminder buckets: struggling (stability under 10 days), intermediate (10–50 days), mastered (50+ days).`;

export const WORKFLOWS_GUIDE = `Common workflows:
- Add cards: list_decks (or create_deck) → search_cards for duplicates → create_cards (max 50 per call; exact duplicates are skipped) → share the study link.
- Fix cards: search_cards or list_cards (include_back: true) → update_card or update_cards.
- Reorganize: move_cards to another deck; list_tags and update_cards to retag.
- Canvas: create_canvas with one HTML file → share its link. Edit with get_canvas (include_html: true) + update_canvas.
- Mind map: create_mind_map with a Markdown outline. Edit with get_mind_map + update_mind_map.
- Delete (two steps): prepare_delete_* → show the preview → explicit yes from the user → commit_delete with the exact name and count → undo_delete within 7 days if they change their mind.
- Study by chat: get_due_cards → ask the front, wait for the answer → reveal the back → submit_review with an honest rating.
- Cards from a book: list_books → list_highlights → create_cards_from_highlights (keeps the link back to the passage).`;

export const GUIDE_TOPICS = ['cards', 'canvas', 'mind_maps', 'fsrs', 'workflows'] as const;
export type GuideTopic = (typeof GUIDE_TOPICS)[number];

export const GUIDES: Record<GuideTopic, { title: string; text: string }> = {
  cards: { title: 'Writing flashcards', text: CARD_GUIDE },
  canvas: { title: 'HTML canvases', text: CANVAS_GUIDE },
  mind_maps: { title: 'Mind map outlines', text: MIND_MAP_GUIDE },
  fsrs: { title: 'How FSRS scheduling works', text: FSRS_GUIDE },
  workflows: { title: 'Common workflows', text: WORKFLOWS_GUIDE },
};
