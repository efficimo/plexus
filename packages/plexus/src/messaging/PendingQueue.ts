import type { PendingMessage, PlexusEnvelope } from "../types.js";

export class PendingQueue {
  private readonly queues = new Map<string, PendingMessage[]>();
  private readonly maxSize: number;

  constructor(maxSize = 50) {
    this.maxSize = maxSize;
  }

  enqueue(envelope: PlexusEnvelope): void {
    const dest = envelope.stamps.to;
    const queue = this.queues.get(dest) ?? [];
    if (queue.length >= this.maxSize) {
      queue.shift(); // éviction FIFO
    }
    queue.push({ envelope, queuedAt: Date.now(), attempts: 0 });
    this.queues.set(dest, queue);
  }

  drain(dest: string): PendingMessage[] {
    const queue = this.queues.get(dest) ?? [];
    this.queues.delete(dest);
    return queue;
  }

  allDestinations(): string[] {
    return Array.from(this.queues.keys());
  }

  size(dest: string): number {
    return this.queues.get(dest)?.length ?? 0;
  }
}
