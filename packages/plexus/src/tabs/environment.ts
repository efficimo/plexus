/**
 * Ce dont les onglets d'un navigateur ont besoin pour partager un nœud : des verrous (Web Locks)
 * et un canal de diffusion (`BroadcastChannel`). `browserTabs()` donne ceux du navigateur ;
 * `MemoryTabs` les simule dans un processus, pour les tests.
 */
export interface TabEnvironment {
  /**
   * Comme `navigator.locks.request` : `callback` reçoit `null` si `ifAvailable` et le verrou est
   * pris ; sinon il est appelé une fois le verrou obtenu, gardé jusqu'à ce que sa promesse se
   * résolve. Un `signal` annule une attente.
   */
  lock(
    name: string,
    options: { ifAvailable?: boolean; signal?: AbortSignal },
    callback: (granted: boolean) => unknown,
  ): Promise<unknown>;
  /** Canal partagé par les onglets : un message n'est pas remis à l'objet qui l'envoie. */
  channel(name: string): TabChannel;
}

export interface TabChannel {
  post(message: unknown): void;
  onMessage(listener: (message: unknown) => void): void;
  close(): void;
}

interface LockManagerLike {
  request(
    name: string,
    options: { ifAvailable?: boolean; signal?: AbortSignal },
    callback: (lock: unknown) => unknown,
  ): Promise<unknown>;
}

/** Web Locks et `BroadcastChannel` du navigateur, ou `undefined` s'il en manque un. */
export function browserTabs(): TabEnvironment | undefined {
  const locks = (globalThis.navigator as { locks?: LockManagerLike } | undefined)?.locks;
  const Channel = globalThis.BroadcastChannel;
  if (typeof locks?.request !== "function" || typeof Channel !== "function") return undefined;
  return {
    lock: (name, options, callback) =>
      locks.request(name, options, (lock) => callback(lock !== null)),
    channel(name) {
      const channel = new Channel(name);
      return {
        post: (message) => channel.postMessage(message),
        onMessage: (listener) =>
          channel.addEventListener("message", (event) => listener((event as MessageEvent).data)),
        close: () => channel.close(),
      };
    },
  };
}

interface LockState {
  held: boolean;
  queue: (() => void)[];
}

/** Un navigateur simulé : ses onglets sont les appels à `connect` qui partagent cet objet. */
export class MemoryTabs implements TabEnvironment {
  private readonly locks = new Map<string, LockState>();
  private readonly channels = new Map<string, Set<MemoryChannel>>();

  async lock(
    name: string,
    options: { ifAvailable?: boolean; signal?: AbortSignal },
    callback: (granted: boolean) => unknown,
  ): Promise<unknown> {
    let state = this.locks.get(name);
    if (!state) {
      state = { held: false, queue: [] };
      this.locks.set(name, state);
    }
    if (state.held) {
      if (options.ifAvailable) return callback(false);
      await this.wait(state, options.signal);
    }
    state.held = true;
    try {
      return await callback(true);
    } finally {
      const next = state.queue.shift();
      if (next) next();
      else state.held = false;
    }
  }

  channel(name: string): TabChannel {
    let members = this.channels.get(name);
    if (!members) {
      members = new Set();
      this.channels.set(name, members);
    }
    return new MemoryChannel(members);
  }

  private wait(state: LockState, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(signal.reason);
        return;
      }
      const grant = () => {
        signal?.removeEventListener("abort", abort);
        resolve();
      };
      const abort = () => {
        state.queue.splice(state.queue.indexOf(grant), 1);
        reject(signal?.reason);
      };
      signal?.addEventListener("abort", abort, { once: true });
      state.queue.push(grant);
    });
  }
}

class MemoryChannel implements TabChannel {
  private readonly listeners: ((message: unknown) => void)[] = [];

  constructor(private readonly members: Set<MemoryChannel>) {
    members.add(this);
  }

  post(message: unknown): void {
    if (!this.members.has(this)) return;
    // Comme un vrai canal : une copie, remise plus tard, aux autres membres seulement.
    const copy = structuredClone(message);
    for (const member of this.members) {
      if (member !== this) setTimeout(() => member.deliver(copy), 0);
    }
  }

  onMessage(listener: (message: unknown) => void): void {
    this.listeners.push(listener);
  }

  close(): void {
    this.members.delete(this);
  }

  private deliver(message: unknown): void {
    if (!this.members.has(this)) return;
    for (const listener of this.listeners) listener(message);
  }
}
