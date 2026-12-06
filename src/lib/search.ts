/** `%text%` for ILIKE, with LIKE wildcards in the user's text escaped. */
export function containsPattern(text: string): string {
  return `%${text.trim().replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
}

/** Comparable form of a card front: case, spacing and punctuation don't make a new card. */
export function normalizeFront(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}
