/* ── Article shape — three per-text numbers, one pass, zero allocation ──────
 * The content engine gates and scores every candidate article on its share
 * of Latin letters, its word count and its sentence count. Those used to be
 * three regex sweeps that materialised a string per letter (~5,000 per
 * article) and a token array each — about 100 ms for a 550-article pool, the
 * largest single cost of a mission build. One hand-written loop answers all
 * three in ~15 ms and yields the SAME numbers, quirks included. Pure: no DB,
 * no server imports — the regression suite compares each value with the
 * expression it replaces. */

export interface BodyStats {
  /** share of code units that are an ASCII letter */
  latinShare: number;
  /** the number `body.split(/\s+/).length` yields */
  words: number;
  /** the number `body.match(/[.!?]\s/g)?.length ?? body.match(/[.!?]$/g)?.length ?? 0` yields */
  sentences: number;
}

/** Whitespace outside ASCII, per JS `\s`. Only reached for code ≥ 0xA0. */
const isWideSpace = (code: number) =>
  code === 0xa0 || code === 0xfeff || code === 0x1680 || (code >= 0x2000 && code <= 0x200a)
  || code === 0x2028 || code === 0x2029 || code === 0x202f || code === 0x205f || code === 0x3000;

/** JS `\s` for one code unit. */
const isSpaceCode = (code: number) =>
  code === 32 || (code >= 9 && code <= 13) || (code >= 0xa0 && isWideSpace(code));

const isEnder = (code: number) => code === 46 || code === 33 || code === 63; // . ! ?

/**
 * Words are the whitespace→word transitions (the body opens on a virtual
 * space); split() adds an empty slot for leading AND trailing whitespace, so
 * both are added back — and an empty body splits into [""].
 * Sentences are enders followed by whitespace; with none of those, a body
 * that merely ENDS on an ender counts as one.
 */
export function bodyStats(body: string): BodyStats {
  let latin = 0;
  let words = 0;
  let sentences = 0;
  let afterSpace = true;
  let afterEnder = false;
  for (let i = 0; i < body.length; i++) {
    const code = body.charCodeAt(i);
    const letter = ((code | 32) - 97) >>> 0 <= 25; // A-Z / a-z
    if (!letter && isSpaceCode(code)) {
      if (afterEnder) sentences++;
      afterSpace = true;
      afterEnder = false;
      continue;
    }
    if (letter) latin++;
    if (afterSpace) words++;
    afterSpace = false;
    afterEnder = isEnder(code);
  }
  const last = body.charCodeAt(body.length - 1);
  return {
    latinShare: body.length ? latin / body.length : 0,
    words: body ? words + (isSpaceCode(body.charCodeAt(0)) ? 1 : 0) + (isSpaceCode(last) ? 1 : 0) : 1,
    sentences: sentences || (isEnder(last) ? 1 : 0),
  };
}
