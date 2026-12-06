/** Horloge injectable (tests). */
export type Clock = () => number;

export interface ExpiringMapOptions {
  /** Plafond mémoire. Au-delà, l'entrée la plus ancienne est oubliée avant son expiration. */
  maxEntries?: number;
  /** Appelé quand une entrée non expirée est oubliée faute de place. */
  onOverflow?: (key: string) => void;
  now?: Clock;
}

/**
 * Table dont chaque entrée vit jusqu'à son échéance. Les entrées expirées sont retirées en tête
 * de l'ordre d'insertion, au fil des écritures : une entrée peut survivre un peu au-delà de son
 * échéance, jamais disparaître avant (sauf plafond atteint, signalé par `onOverflow`).
 */
export class ExpiringMap<V> {
  private readonly entries = new Map<string, { value: V; expiresAt: number }>();
  private readonly maxEntries: number;
  private readonly onOverflow?: (key: string) => void;
  private readonly now: Clock;

  constructor(options: ExpiringMapOptions = {}) {
    this.maxEntries = options.maxEntries ?? 100_000;
    this.onOverflow = options.onOverflow;
    this.now = options.now ?? Date.now;
  }

  get size(): number {
    return this.entries.size;
  }

  get(key: string): V | undefined {
    const entry = this.entries.get(key);
    if (!entry || entry.expiresAt < this.now()) return undefined;
    return entry.value;
  }

  has(key: string): boolean {
    return this.get(key) !== undefined;
  }

  delete(key: string): void {
    this.entries.delete(key);
  }

  set(key: string, value: V, expiresAt: number): void {
    this.prune();
    this.entries.delete(key);
    if (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) {
        this.entries.delete(oldest);
        this.onOverflow?.(oldest);
      }
    }
    this.entries.set(key, { value, expiresAt });
  }

  private prune(): void {
    const now = this.now();
    for (const [key, entry] of this.entries) {
      if (entry.expiresAt >= now) break;
      this.entries.delete(key);
    }
  }
}

/**
 * `msgId` déjà traités, pour ignorer doublons et rejeux. Un `msgId` est gardé jusqu'à
 * `emitAt + windowMs` : au-delà, la fenêtre anti-rejeu rejette le message de toute façon. Les
 * deux contrôles se relaient, sans trou entre eux.
 */
export class SeenMessages {
  private readonly seen: ExpiringMap<true>;

  constructor(
    private readonly windowMs: number,
    options: ExpiringMapOptions = {},
  ) {
    this.seen = new ExpiringMap(options);
  }

  has(msgId: string): boolean {
    return this.seen.has(msgId);
  }

  /** Retourne `false` si le message a déjà été vu, sinon le marque et retourne `true`. */
  markIfNew(msgId: string, emitAt: number): boolean {
    if (this.seen.has(msgId)) return false;
    this.seen.set(msgId, true, emitAt + this.windowMs);
    return true;
  }
}
