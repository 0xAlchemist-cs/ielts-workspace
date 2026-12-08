/* ── Multi-pattern counting — how many patterns occur in a text ─────────────
 * `text.includes(p)` for every pattern is O(patterns × text): the content
 * engine asks it for ~50 expressions against ~550 articles (≈2.8M characters)
 * on every mission build. A single alternation regex is not the answer
 * either — /ab|bc/g finds NON-overlapping matches, so "abc" reports one of
 * the two.
 *
 * An Aho–Corasick automaton answers exactly: one pass over the text, every
 * pattern — overlapping or not — counted once. Pure, no I/O, no DB. */

interface CounterOptions {
  /** weights[p] is added once when pattern p occurs (default 1) */
  weights?: ArrayLike<number>;
}

/** Build a counter for the given patterns. The returned function reports the
 *  weighted number of patterns that occur in its argument — the same number
 *  `patterns.reduce((n, p) => text.includes(p) ? n + weight(p) : n, 0)`
 *  yields. Matching is by UTF-16 code unit: lowercase both sides yourself
 *  when you want case-insensitivity. */
export function occurrenceCounter(patterns: string[], { weights }: CounterOptions = {}): (text: string) => number {
  // ── trie: one node per pattern prefix ───────────────────────────────────
  // next[s][code]: ASCII edge from state s (0 = root = "no edge");
  // wide[s]: edges outside ASCII; pats[s]: patterns ending exactly at s.
  const next: number[][] = [];
  const wide: (Map<string, number> | undefined)[] = [];
  const pats: number[][] = [];
  const newNode = (): number => {
    next.push(new Array<number>(128).fill(0));
    wide.push(undefined);
    pats.push([]);
    return next.length - 1;
  };
  newNode(); // the root

  // An empty pattern occurs in every text, as far as includes() is concerned.
  let hits0 = 0;
  const weight = (p: number) => weights?.[p] ?? 1;
  patterns.forEach((p, i) => {
    if (!p) hits0 += weight(i);
    let s = 0;
    for (let k = 0; k < p.length; k++) {
      const ch = p[k]!; // by code unit — the scan below walks the text the same way
      const code = ch.charCodeAt(0);
      let t = code < 128 ? next[s]![code]! : (wide[s]?.get(ch) ?? 0);
      if (t === 0) {
        t = newNode();
        if (code < 128) next[s]![code] = t;
        else (wide[s] ??= new Map()).set(ch, t);
      }
      s = t;
    }
    pats[s]!.push(i);
  });

  // ── fail links, breadth-first: fail(v) = goto(fail(parent(v)), edge) ─────
  const count = next.length;
  const fail = new Int32Array(count);
  const dict = new Int32Array(count); // nearest suffix state that ends a pattern
  const goto = (s: number, ch: string, code: number): number => {
    while (true) {
      const t = code < 128 ? next[s]![code]! : (wide[s]?.get(ch) ?? 0);
      if (t !== 0 || s === 0) return t;
      s = fail[s]!;
    }
  };
  const queue: number[] = [];
  for (let code = 0; code < 128; code++) if (next[0]![code]) queue.push(next[0]![code]!);
  for (const v of wide[0]?.values() ?? []) queue.push(v);
  for (let head = 0; head < queue.length; head++) {
    const u = queue[head]!;
    const edges: [string, number][] = [];
    for (let code = 0; code < 128; code++) if (next[u]![code]) edges.push([String.fromCharCode(code), next[u]![code]!]);
    for (const [ch, t] of wide[u] ?? []) edges.push([ch, t]);
    for (const [ch, v] of edges) {
      const f = goto(fail[u]!, ch, ch.charCodeAt(0));
      fail[v] = f;
      dict[v] = pats[f]!.length > 0 ? f : dict[f]!;
      queue.push(v);
    }
  }

  // ── flat tables for the scan loop ────────────────────────────────────────
  // `table` starts as the trie (0 = no edge) and is completed into a full
  // automaton on demand by the scan below.
  const table = new Int32Array(count * 128);
  const ends = new Uint8Array(count); // 1 = a pattern ends exactly at this state
  for (let s = 0; s < count; s++) {
    table.set(next[s]!, s * 128);
    ends[s] = pats[s]!.length > 0 ? 1 : 0;
  }
  const seen = new Uint8Array(patterns.length);

  return (text: string): number => {
    let s = 0;
    let hits = hits0;
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      let t: number;
      if (code < 128) {
        t = table[(s << 7) + code]!;
        if (t === 0 && s !== 0) {
          // no edge: follow fail links until one has it, and REMEMBER the
          // answer — the trie slot becomes the completed automaton's step, so
          // this (state, char) pair never hops again
          let f = fail[s]!;
          while (true) {
            t = table[(f << 7) + code]!;
            if (t !== 0 || f === 0) break;
            f = fail[f]!;
          }
          table[(s << 7) + code] = t;
        }
      } else {
        const ch = text[i]!;
        t = wide[s]?.get(ch) ?? 0;
        while (t === 0 && s !== 0) {
          s = fail[s]!;
          t = wide[s]?.get(ch) ?? 0;
        }
      }
      if (t === 0) {
        s = 0; // nowhere to go: back to the root (a memoised 0 means the same)
        continue;
      }
      s = t;
      // collect this state's patterns, then every suffix state's
      for (let d = ends[s] ? s : dict[s]!; d !== 0; d = dict[d]!) {
        for (const p of pats[d]!) {
          if (!seen[p]) {
            seen[p] = 1;
            hits += weight(p);
          }
        }
      }
    }
    seen.fill(0);
    return hits;
  };
}
