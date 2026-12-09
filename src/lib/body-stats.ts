
export interface BodyStats {
  /** share of code units that are an ASCII letter */
  latinShare: number;
  words: number;
  sentences: number;
}

const isWideSpace = (code: number) =>
  code === 0xa0 || code === 0xfeff || code === 0x1680 || (code >= 0x2000 && code <= 0x200a)
  || code === 0x2028 || code === 0x2029 || code === 0x202f || code === 0x205f || code === 0x3000;

const isSpaceCode = (code: number) =>
  code === 32 || (code >= 9 && code <= 13) || (code >= 0xa0 && isWideSpace(code));

const isEnder = (code: number) => code === 46 || code === 33 || code === 63;

export function bodyStats(body: string): BodyStats {
  let latin = 0;
  let words = 0;
  let sentences = 0;
  let afterSpace = true;
  let afterEnder = false;
  for (let i = 0; i < body.length; i++) {
    const code = body.charCodeAt(i);
    const letter = ((code | 32) - 97) >>> 0 <= 25;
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
