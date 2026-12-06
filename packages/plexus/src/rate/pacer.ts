import { PlexusRateLimitError } from "../errors.js";
import { BucketMap, type Rate } from "./limits.js";

/** Marge sous les limites annoncées : l'horloge et le réseau regroupent parfois les envois. */
const RATE_MARGIN = 0.9;
const BURST_MARGIN = 0.5;

interface Waiter {
  wanted(): { key: string; rate: Rate }[];
  since: number;
  resolve(): void;
  reject(error: Error): void;
}

/**
 * La file de l'émetteur : un envoi attend que les limites annoncées par ses pairs le laissent
 * partir, au lieu de se faire refuser par eux. Une file par destination (`lane`) : une
 * destination lente n'en retarde pas une autre. Bornée en nombre et en durée d'attente.
 */
export class SendPacer {
  private readonly buckets: BucketMap;
  private readonly lanes = new Map<string, Waiter[]>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private pending = 0;

  constructor(
    private readonly queue: { maxPending: number; maxWaitMs: number },
    /** Un envoi de `lane` doit attendre : l'occasion de demander une limite plus précise. */
    private readonly onWait: (lane: string) => void = () => {},
    private readonly now: () => number = Date.now,
  ) {
    this.buckets = new BucketMap(now);
  }

  /**
   * Attend que les seaux de `wanted` (relus à chaque essai : la route peut changer) aient un jeton.
   * Rejette en `PlexusRateLimitError` si la file est pleine ou l'attente trop longue.
   */
  acquire(lane: string, wanted: () => { key: string; rate: Rate }[]): Promise<void> {
    if (this.pending >= this.queue.maxPending) {
      return Promise.reject(
        new PlexusRateLimitError(0, "Rate limit reached: sending queue is full"),
      );
    }
    return new Promise((resolve, reject) => {
      let queue = this.lanes.get(lane);
      if (!queue) {
        queue = [];
        this.lanes.set(lane, queue);
      }
      queue.push({ wanted, since: this.now(), resolve, reject });
      this.pending++;
      if (queue.length === 1) this.pump(lane);
    });
  }

  /** Rejette tout ce qui attend (le nœud quitte le maillage). */
  clear(error: Error): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    for (const queue of this.lanes.values()) {
      for (const waiter of queue) waiter.reject(error);
    }
    this.lanes.clear();
    this.pending = 0;
  }

  private pump(lane: string): void {
    this.timers.delete(lane);
    const queue = this.lanes.get(lane);
    while (queue && queue.length > 0) {
      const head = queue[0];
      const wanted = head.wanted().map(({ key, rate }) => ({
        // Le débit fait partie de la clé : une limite annoncée qui change donne un seau neuf.
        key: `${key}|${rate.messages}|${rate.burst ?? ""}`,
        rate: margin(rate),
      }));
      const wait = this.buckets.take(wanted);
      if (wait !== undefined) this.onWait(lane);
      if (wait !== undefined && this.now() - head.since + wait <= this.queue.maxWaitMs) {
        // Pas d'`unref` : un envoi qui attend est du travail en cours. L'attente est bornée par
        // `maxWaitMs`, et `leave` vide la file.
        this.timers.set(
          lane,
          setTimeout(() => this.pump(lane), wait),
        );
        return;
      }
      queue.shift();
      this.pending--;
      if (wait === undefined) head.resolve();
      else head.reject(new PlexusRateLimitError(wait));
    }
    this.lanes.delete(lane);
  }
}

function margin(rate: Rate): Rate {
  const burst = rate.burst ?? 2 * rate.messages;
  return {
    messages: rate.messages * RATE_MARGIN,
    burst: Math.max(1, Math.floor(burst * BURST_MARGIN)),
  };
}
