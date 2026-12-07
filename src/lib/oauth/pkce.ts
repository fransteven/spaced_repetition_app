import { createHash, timingSafeEqual } from 'node:crypto';

/** RFC 7636: 43–128 characters from the unreserved set. */
const VERIFIER_SHAPE = /^[A-Za-z0-9\-._~]{43,128}$/;
/** base64url of a sha256 digest is always 43 characters. */
const CHALLENGE_SHAPE = /^[A-Za-z0-9\-_]{43}$/;

export function isCodeChallenge(value: string): boolean {
  return CHALLENGE_SHAPE.test(value);
}

export function s256(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url');
}

/** PKCE S256 check in constant time. Only S256 is supported ("plain" is refused at /authorize). */
export function verifyPkce(verifier: string, challenge: string): boolean {
  if (!VERIFIER_SHAPE.test(verifier) || !isCodeChallenge(challenge)) return false;
  const expected = Buffer.from(challenge);
  const actual = Buffer.from(s256(verifier));
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
