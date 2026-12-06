import { describe, expect, it } from 'vitest';

import { redactInput } from './redact';

describe('redactInput', () => {
  it('replaces html with its size, hides secrets and truncates long text', () => {
    const redacted = redactInput({
      html: '<p>'.padEnd(3000, 'x'),
      api_key: 'sk-123',
      cards: [{ front: 'Q', back: 'b'.repeat(500) }],
      deck_id: 'deck-1',
    });
    expect(redacted.html).toBe('[html 3 KB]');
    expect(redacted.api_key).toBe('[REDACTED]');
    expect(redacted.deck_id).toBe('deck-1');
    const [card] = redacted.cards as { back: string }[];
    expect(card.back.length).toBeLessThan(260);
    expect(card.back).toContain('[500 chars]');
  });

  it('caps long arrays', () => {
    const redacted = redactInput({ card_ids: Array.from({ length: 30 }, (_, index) => `id-${index}`) });
    expect(redacted.card_ids).toHaveLength(21);
  });
});
