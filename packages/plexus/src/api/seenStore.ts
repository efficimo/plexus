import { createCache } from "@efficimo/cache";
import { verifyProfile } from "../identity/user.js";
import type { SeenBook, SeenRecord } from "./seen.js";

/** Où le carnet est rangé d'une session à l'autre. */
export interface SeenStorage {
  load(): Promise<unknown>;
  save(records: SeenRecord[], ttlMs: number): Promise<void>;
  close(): void;
}

/** Une entrée `@efficimo/cache` (clé `users`) dans la base IndexedDB `name`. */
export function cacheSeenStorage(name: string): SeenStorage {
  // Pas de verrou entre onglets : seul le gateway écrit, et il n'y a pas de `getOrSet`.
  const cache = createCache({ name, namespace: "seen", locks: null });
  return {
    load: () => cache.get("users"),
    save: (records, ttlMs) => cache.set("users", records, { ttl: Math.max(ttlMs, 1) }),
    close: () => cache.close(),
  };
}

/** Au plus une écriture par `WRITE_DELAY_MS` ; un `lastSeen` qui avance seul attend `REFRESH_MS`. */
const WRITE_DELAY_MS = 5_000;
const REFRESH_MS = 60_000;

/**
 * Relie le carnet à son stockage : le relit et le revérifie au démarrage, puis le range quand il
 * change. Seul l'onglet qui porte le nœud (`canWrite`) écrit ; les autres ne font que lire.
 */
export class SeenSync {
  private loaded = false;
  private closed = false;
  private dirty = false;
  private lastSaved = 0;
  private timer?: ReturnType<typeof setTimeout>;

  constructor(
    private readonly book: SeenBook,
    private readonly storage: SeenStorage,
    private readonly canWrite: () => boolean,
    private readonly report: (context: string, error: unknown) => void,
    private readonly now: () => number = Date.now,
  ) {}

  /** Relit le carnet rangé. Une entrée invalide (profil modifié, format ancien) est écartée. */
  async load(): Promise<void> {
    try {
      const saved = await this.storage.load();
      const records: SeenRecord[] = [];
      let rejected = false;
      for (const entry of Array.isArray(saved) ? saved : []) {
        const record = await readRecord(entry);
        if (record) records.push(record);
        else rejected = true;
      }
      if (this.closed) return;
      this.book.restore(records);
      this.loaded = true;
      // Ce qui a été vu pendant la lecture, ou une entrée écartée : à ranger.
      this.changed(true);
      if (rejected) this.dirty = true;
    } catch (error) {
      this.loaded = true;
      this.report("seen", error);
    }
  }

  /** Le carnet a changé : `significant` pour un arrivant, un départ ou un profil plus récent. */
  changed(significant: boolean): void {
    if (!this.loaded || this.closed || !this.canWrite()) return;
    if (!significant && this.now() - this.lastSaved < REFRESH_MS) return;
    this.dirty = true;
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      void this.flush();
    }, WRITE_DELAY_MS);
  }

  /** Range tout de suite ce qui attend. `force` : même depuis un onglet qui ne porte pas le nœud. */
  async flush(force = false): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    // Avant la lecture, une écriture remplacerait le carnet rangé par ce que la session a vu.
    if (!this.loaded || !this.dirty || !(force || this.canWrite())) return;
    this.dirty = false;
    this.lastSaved = this.now();
    try {
      await this.storage.save(this.book.snapshot(), this.book.ttlMs);
    } catch (error) {
      this.report("seen", error);
    }
  }

  /** Oubli explicite (`mesh.forget`) : rangé aussitôt, quel que soit l'onglet. */
  async forgotten(): Promise<void> {
    this.dirty = true;
    await this.flush(true);
  }

  async close(): Promise<void> {
    this.dirty = true;
    await this.flush();
    this.closed = true;
    this.storage.close();
  }
}

async function readRecord(entry: unknown): Promise<SeenRecord | undefined> {
  if (typeof entry !== "object" || entry === null) return undefined;
  const { profile, lastSeen, direct, trusted } = entry as Partial<SeenRecord>;
  if (typeof lastSeen !== "number" || !Number.isFinite(lastSeen)) return undefined;
  if (!(await verifyProfile(profile))) return undefined;
  return {
    profile: profile as SeenRecord["profile"],
    lastSeen,
    direct: direct === true,
    ...(trusted === true && { trusted: true }),
  };
}
