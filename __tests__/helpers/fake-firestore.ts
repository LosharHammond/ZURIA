/**
 * In-memory stand-in for the Firebase Admin Firestore API — a TEST MOCK, not
 * Firestore. It models the parts the ledger relies on:
 *
 *  - transactions read a consistent snapshot and buffer writes;
 *  - commit is all-or-nothing (a throw inside the callback writes nothing);
 *  - optimistic concurrency: if any document or query a transaction read
 *    changed before it commits, the transaction is retried (as Firestore
 *    does), so concurrent writers cannot both apply stale reads;
 *  - tx.create fails when the document exists; tx.update fails when missing.
 *
 * Passing these tests shows the ledger logic is correct under these
 * semantics. It does not prove behaviour against real Firestore; see
 * __tests__/emulator for tests that run against the Firestore emulator.
 */

type Data = Record<string, unknown>;
interface Stored { data: Data; version: number }

export class FakeFirestore {
  docs = new Map<string, Stored>();
  private clock = 0;
  commits = 0;
  /** Await between reads and commit, to interleave concurrent transactions. */
  yieldBeforeCommit: () => Promise<void> = () => Promise.resolve();
  /** Make the next N commits fail with this error (simulates outages). */
  failNextCommits: { count: number; error: Error } | null = null;

  seed(path: string, data: Data) { this.docs.set(path, { data: structuredClone(data), version: ++this.clock }); }
  get(path: string): Data | undefined { const d = this.docs.get(path); return d ? structuredClone(d.data) : undefined; }
  all(collection: string): Array<Data & { id: string }> {
    return [...this.docs.entries()].filter(([k]) => k.split("/")[0] === collection && k.split("/").length === 2)
      .map(([k, v]) => ({ ...structuredClone(v.data), id: (v.data.id as string) ?? k.split("/")[1] }));
  }

  collection(name: string) { return new CollRef(this, name); }
  batch() {
    const writes: Array<() => void> = [];
    return {
      set: (ref: DocRef, data: Data, opts?: { merge?: boolean }) => { writes.push(() => this.write(ref.path, data, opts?.merge)); },
      update: (ref: DocRef, data: Data) => { writes.push(() => this.write(ref.path, data, true)); },
      commit: async () => { writes.forEach((w) => w()); },
    };
  }

  write(path: string, data: Data, merge = false) {
    const prev = this.docs.get(path);
    const next = merge && prev ? { ...prev.data, ...structuredClone(data) } : structuredClone(data);
    this.docs.set(path, { data: next, version: ++this.clock });
  }
  delete(path: string) { this.docs.delete(path); this.clock++; }

  matching(collection: string, filters: Array<[string, unknown]>, limit: number) {
    return [...this.docs.entries()]
      .filter(([k, v]) => k.split("/").length === 2 && k.split("/")[0] === collection && filters.every(([f, val]) => v.data[f] === val))
      .slice(0, limit);
  }

  async runTransaction<T>(fn: (tx: FakeTx) => Promise<T>, opts?: { readOnly?: boolean }): Promise<T> {
    for (let attempt = 0; attempt < 25; attempt++) {
      const tx = new FakeTx(this);
      const result = await fn(tx); // a throw here propagates: nothing is written
      if (opts?.readOnly) return result;
      await this.yieldBeforeCommit();
      if (!tx.stillValid()) continue; // contention → retry like Firestore
      if (this.failNextCommits && this.failNextCommits.count > 0) {
        this.failNextCommits.count--;
        throw this.failNextCommits.error;
      }
      tx.apply();
      this.commits++;
      return result;
    }
    throw new Error("Transaction contention: too many retries");
  }
}

class Snap {
  constructor(readonly id: string, private readonly value: Data | undefined) {}
  get exists() { return this.value !== undefined; }
  data() { return this.value === undefined ? undefined : structuredClone(this.value); }
}

class DocRef {
  constructor(readonly db: FakeFirestore, readonly path: string) {}
  get id() { return this.path.split("/").pop()!; }
  async get() { return new Snap(this.id, this.db.get(this.path)); }
  async set(data: Data, opts?: { merge?: boolean }) { this.db.write(this.path, data, opts?.merge); }
  async update(data: Data) {
    if (!this.db.get(this.path)) throw Object.assign(new Error("NOT_FOUND"), { code: 5 });
    this.db.write(this.path, data, true);
  }
  async delete() { this.db.delete(this.path); }
  collection(name: string) { return new CollRef(this.db, `${this.path}/${name}`); }
}

class Query {
  constructor(readonly db: FakeFirestore, readonly name: string, readonly filters: Array<[string, unknown]> = [], readonly max = 10_000) {}
  where(field: string, op: string, value: unknown) {
    if (op !== "==") throw new Error(`FakeFirestore supports only == filters (got ${op})`);
    return new Query(this.db, this.name, [...this.filters, [field, value]], this.max);
  }
  orderBy() { return this; }
  limit(n: number) { return new Query(this.db, this.name, this.filters, n); }
  async get() { return querySnap(this.db.matching(this.name, this.filters, this.max)); }
}

class CollRef extends Query {
  constructor(db: FakeFirestore, name: string) { super(db, name); }
  doc(id?: string) { return new DocRef(this.db, `${this.name}/${id ?? Math.random().toString(36).slice(2)}`); }
  async add(data: Data) { const ref = this.doc(); await ref.set(data); return ref; }
}

function querySnap(rows: Array<[string, Stored]>) {
  const docs = rows.map(([k, v]) => new Snap(k.split("/").pop()!, structuredClone(v.data)));
  return { docs, size: docs.length, empty: docs.length === 0 };
}

export class FakeTx {
  private reads = new Map<string, number>(); // path → version (0 = missing)
  private queries: Array<{ q: Query; keys: string }> = [];
  private writes: Array<{ path: string; data: Data | null; mode: "set" | "create" | "update" }> = [];
  constructor(private readonly db: FakeFirestore) {}

  async get(target: DocRef | Query) {
    if (this.writes.length) throw new Error("Firestore transactions require all reads before writes");
    if (target instanceof DocRef) {
      this.reads.set(target.path, this.db.docs.get(target.path)?.version ?? 0);
      return new Snap(target.id, this.db.get(target.path));
    }
    const rows = this.db.matching(target.name, target.filters, target.max);
    this.queries.push({ q: target, keys: rows.map(([k, v]) => `${k}@${v.version}`).join(",") });
    return querySnap(rows);
  }
  set(ref: DocRef, data: Data) { this.writes.push({ path: ref.path, data, mode: "set" }); return this; }
  create(ref: DocRef, data: Data) { this.writes.push({ path: ref.path, data, mode: "create" }); return this; }
  update(ref: DocRef, data: Data) { this.writes.push({ path: ref.path, data, mode: "update" }); return this; }
  delete(ref: DocRef) { this.writes.push({ path: ref.path, data: null, mode: "set" }); return this; }

  stillValid(): boolean {
    for (const [path, version] of this.reads) if ((this.db.docs.get(path)?.version ?? 0) !== version) return false;
    for (const { q, keys } of this.queries) {
      const now = this.db.matching(q.name, q.filters, q.max).map(([k, v]) => `${k}@${v.version}`).join(",");
      if (now !== keys) return false;
    }
    return true;
  }

  apply() {
    // Validate every write first so the commit is all-or-nothing.
    for (const w of this.writes) {
      const exists = this.db.docs.has(w.path);
      if (w.mode === "create" && exists) throw Object.assign(new Error(`ALREADY_EXISTS: ${w.path}`), { code: 6 });
      if (w.mode === "update" && !exists) throw Object.assign(new Error(`NOT_FOUND: ${w.path}`), { code: 5 });
    }
    for (const w of this.writes) {
      if (w.data === null) this.db.delete(w.path);
      else this.db.write(w.path, w.data, w.mode === "update");
    }
  }
}
