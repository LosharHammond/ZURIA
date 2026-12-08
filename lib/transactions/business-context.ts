/** Facts loaded by the server for this business, never accepted from a client. */
export interface EntryBusinessContext {
  products: Array<{ name: string; unit: string | null; sellingPrice: number | null }>;
  people: string[];
}

export const EMPTY_ENTRY_CONTEXT: EntryBusinessContext = { products: [], people: [] };
export const baseProductName = (name: string) => name.replace(/\s*\([^)]*\)\s*$/, "").trim();
const normalized = (name: string) => name.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "").replace(/s$/, "");

/** Bounded identifier comparison; Groq handles language, this verifies spelling evidence. */
export function similarName(left: string, right: string): boolean {
  const a = normalized(left), b = normalized(right);
  if (!a || !b) return false;
  if (a === b) return true;
  if (Math.min(a.length, b.length) < 3) return false;
  const limit = Math.min(a.length, b.length) >= 5 ? 2 : 1;
  if (Math.abs(a.length - b.length) > limit) return false;
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      const swap = i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1];
      next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      // Common adjacent keyboard transpositions (saop/soap) count as one edit.
      if (swap && a.slice(0, i - 2) === b.slice(0, j - 2)) next[j] = Math.min(next[j], 1);
    }
    row = next;
  }
  return row[b.length] <= limit;
}
