export function plural(n: number, one: string, many?: string): string {
  const word = n === 1 ? one : (many ?? `${one}s`);
  return `${n} ${word}`;
}

export function s(n: number): string {
  return n === 1 ? "" : "s";
}
