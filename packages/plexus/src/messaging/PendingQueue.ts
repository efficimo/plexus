import type { PlexusEnvelope } from "../types.js";

/** Ce qui peut attendre une route : il suffit d'en connaître le destinataire. */
export interface Routable {
  stamps: { to: string };
}

/** Message en attente d'une route, avec de quoi prévenir l'émetteur de son sort. */
export interface PendingMessage<T extends Routable = PlexusEnvelope> {
  item: T;
  queuedAt: number;
  /** Le message a quitté le nœud. */
  resolve(): void;
  /** Le message a été abandonné (file pleine, expiration, départ du nœud). */
  reject(error: Error): void;
}

/** Files d'attente par destination, bornées : au-delà de `maxSize`, le plus ancien est évincé. */
export class PendingQueue<T extends Routable = PlexusEnvelope> {
  private readonly queues = new Map<string, PendingMessage<T>[]>();

  constructor(
    private readonly maxSize = 50,
    private readonly now: () => number = Date.now,
  ) {}

  /** Met un message en file. Retourne le message évincé, s'il y en a un. */
  enqueue(
    item: T,
    settle: Pick<PendingMessage<T>, "resolve" | "reject">,
  ): PendingMessage<T> | undefined {
    const dest = item.stamps.to;
    const queue = this.queues.get(dest) ?? [];
    const evicted = queue.length >= this.maxSize ? queue.shift() : undefined;
    queue.push({ item, queuedAt: this.now(), ...settle });
    this.queues.set(dest, queue);
    return evicted;
  }

  drain(dest: string): PendingMessage<T>[] {
    const queue = this.queues.get(dest) ?? [];
    this.queues.delete(dest);
    return queue;
  }

  /** Retire et retourne les messages en file depuis plus de `maxAgeMs`. */
  expire(maxAgeMs: number): PendingMessage<T>[] {
    const deadline = this.now() - maxAgeMs;
    const expired: PendingMessage<T>[] = [];
    for (const [dest, queue] of this.queues) {
      const kept = queue.filter((message) => {
        if (message.queuedAt >= deadline) return true;
        expired.push(message);
        return false;
      });
      if (kept.length > 0) this.queues.set(dest, kept);
      else this.queues.delete(dest);
    }
    return expired;
  }

  /** Vide toutes les files. */
  clear(): PendingMessage<T>[] {
    const all = [...this.queues.values()].flat();
    this.queues.clear();
    return all;
  }

  destinations(): string[] {
    return [...this.queues.keys()];
  }

  size(dest: string): number {
    return this.queues.get(dest)?.length ?? 0;
  }
}
