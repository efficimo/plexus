import { DeferredMap } from "@efficimo/deferred-promise";
import { Observable, ObservableValue } from "@efficimo/observable";
import type { MeshPort } from "../api/port.js";
import { PlexusStateError, PlexusTimeoutError } from "../errors.js";
import type { PlexusUser } from "../identity/user.js";
import type { Plexus } from "../Plexus.js";
import type { Capacity, NodeEntry, UserEntry } from "../types.js";
import type { TabChannel, TabEnvironment } from "./environment.js";
import {
  type EventName,
  fromWireError,
  type GatewayFrame,
  type HandlerDeclaration,
  type HandlerRegistry,
  isFrame,
  type NodeSnapshot,
  type Operation,
  type SatelliteFrame,
  type TabLink,
  type TabRole,
  type WireError,
} from "./protocol.js";

type Events = {
  [K in
    | "onMessageReceived"
    | "onResponse"
    | "onMessageDropped"
    | "onRouteViolation"
    | "onError"
    | "onSessionSettled"]: Observable<Parameters<Parameters<Plexus[K]["subscribe"]>[0]>[0]>;
};

const HELLO_INTERVAL_MS = 200;

/**
 * Filet de sécurité : au-delà, une opération relayée au gateway échoue chez l'appelant, au lieu
 * d'attendre le départ de l'onglet. Large devant ce que le gateway peut mettre à répondre (envoi
 * en attente de route, file de l'émetteur) ; une requête y ajoute son propre délai.
 */
const OPERATION_TIMEOUT_MS = 120_000;
const REQUEST_MARGIN_MS = 30_000;

/**
 * Le nœud d'un onglet satellite : celui du gateway, vu par le canal des onglets. L'état arrive
 * par instantané puis par changements ; les envois partent par le gateway.
 */
export class SatellitePort implements MeshPort {
  readonly nodes: ObservableValue<Record<string, NodeEntry>>;
  readonly users: ObservableValue<Record<string, UserEntry>>;
  readonly capacity: ObservableValue<Capacity>;
  readonly onRequest = new Observable<
    Parameters<Parameters<Plexus["onRequest"]["subscribe"]>[0]>[0]
  >();
  readonly onMessageReceived: Events["onMessageReceived"] = new Observable();
  readonly onResponse: Events["onResponse"] = new Observable();
  readonly onMessageDropped: Events["onMessageDropped"] = new Observable();
  readonly onRouteViolation: Events["onRouteViolation"] = new Observable();
  readonly onError: Events["onError"] = new Observable();
  readonly onSessionSettled: Events["onSessionSettled"] = new Observable();
  readonly nodeId: string;
  readonly link: TabLink;
  readonly storage: NodeSnapshot["storage"];

  private currentUser: PlexusUser;
  private registry: HandlerRegistry;
  private readonly handlers = new Map<string, HandlerDeclaration>();
  /** Résultats attendus du gateway, par opération. */
  private readonly pending = new DeferredMap<string, unknown>();
  private closed = false;

  private readonly watch = new AbortController();

  /**
   * Rejoint le gateway du navigateur : attend l'instantané du nœud, puis surveille le verrou de
   * l'onglet qui le porte. L'onglet appelant garde déjà le sien (le gateway sait ainsi quand il se
   * ferme). `onLost` : l'onglet du gateway a disparu, ce port ne sert plus.
   */
  static async connect(
    environment: TabEnvironment,
    options: {
      namespace: string;
      tabId: string;
      startedAt: number;
      timeoutMs: number;
      onLost(): void;
      /** Délai d'une opération relayée au gateway (défaut : 2 minutes). */
      operationTimeoutMs?: number;
    },
  ): Promise<SatellitePort> {
    const { namespace, tabId } = options;
    const channel = environment.channel(`${namespace}-tabs`);
    try {
      const snapshot = await new Promise<NodeSnapshot>((resolve, reject) => {
        const hello = () =>
          channel.post({ kind: "hello", from: tabId, startedAt: options.startedAt });
        const retry = setInterval(hello, HELLO_INTERVAL_MS);
        const timer = setTimeout(() => {
          clearInterval(retry);
          reject(new PlexusStateError("The tab holding this browser's node did not answer"));
        }, options.timeoutMs);
        channel.onMessage((frame) => {
          if (!isFrame<GatewayFrame>(frame) || frame.kind !== "state" || frame.to !== tabId) return;
          clearInterval(retry);
          clearTimeout(timer);
          resolve(frame.snapshot);
        });
        hello();
      });
      const port = new SatellitePort(
        channel,
        tabId,
        snapshot,
        options.onLost,
        options.operationTimeoutMs ?? OPERATION_TIMEOUT_MS,
      );
      // Obtenir le verrou de l'onglet du gateway, c'est le savoir fermé.
      environment
        .lock(`${namespace}-tab-${snapshot.tabId}`, { signal: port.watch.signal }, () =>
          port.lose(),
        )
        .catch(() => undefined);
      return port;
    } catch (error) {
      channel.close();
      throw error;
    }
  }

  private constructor(
    private readonly channel: TabChannel,
    private readonly tabId: string,
    snapshot: NodeSnapshot,
    private readonly onLost: () => void,
    private readonly operationTimeoutMs: number,
  ) {
    this.currentUser = snapshot.user;
    this.nodes = new ObservableValue(snapshot.nodes);
    this.users = new ObservableValue(snapshot.users);
    this.capacity = new ObservableValue(snapshot.capacity);
    this.registry = snapshot.handlers;
    this.storage = snapshot.storage;
    this.nodeId = snapshot.nodeId;
    channel.onMessage((frame) => {
      if (isFrame<GatewayFrame>(frame)) this.receive(frame);
    });
    this.link = {
      role: new ObservableValue<TabRole>("satellite"),
      register: (type, declaration) => {
        const { exclusive } = declaration;
        const known = this.registry[type];
        const others = (known?.tabs ?? []).filter((id) => id !== tabId);
        if (others.length > 0 && (exclusive || known?.exclusive)) {
          throw new PlexusStateError(`Another tab already handles "${type}"`);
        }
        this.handlers.set(type, declaration);
        this.publishHandlers();
        return {
          unsubscribe: () => {
            this.handlers.delete(type);
            this.publishHandlers();
          },
        };
      },
      claimInvite: (secret, expiresAt) =>
        this.post({ kind: "invite", from: tabId, secret, expiresAt }),
    };
  }

  get userId(): string {
    return this.currentUser.certificate.userId;
  }

  get user(): PlexusUser {
    return this.currentUser;
  }

  async join(): Promise<void> {
    // Le gateway a déjà rejoint le maillage.
  }

  async leave(): Promise<void> {
    if (this.closed) return;
    this.post({ kind: "bye", from: this.tabId });
    this.shutdown("The tab left before the operation completed");
  }

  /** L'onglet du gateway a disparu : ce qu'il faisait pour cet onglet ne reviendra pas. */
  private lose(): void {
    if (this.closed) return;
    this.shutdown("The tab holding this browser's node closed before the operation completed");
    this.onLost();
  }

  private shutdown(reason: string): void {
    this.closed = true;
    this.watch.abort();
    this.channel.close();
    this.pending.clear(new PlexusStateError(reason));
  }

  async updateProfile(profile: Parameters<Plexus["updateProfile"]>[0]): Promise<void> {
    await this.run("updateProfile", profile);
  }

  async refreshRates(userId?: string): Promise<void> {
    await this.run("refreshRates", { userId });
  }

  async send(options: Parameters<Plexus["send"]>[0]): Promise<void> {
    await this.run("send", options);
  }

  createOffer(options?: Parameters<Plexus["createOffer"]>[0]): ReturnType<Plexus["createOffer"]> {
    return this.run("createOffer", options ?? {}) as ReturnType<Plexus["createOffer"]>;
  }

  acceptSignal(...args: Parameters<Plexus["acceptSignal"]>): ReturnType<Plexus["acceptSignal"]> {
    const [signal, options] = args;
    return this.run("acceptSignal", { signal, options }) as ReturnType<Plexus["acceptSignal"]>;
  }

  async cancelOffer(sessionId: string): Promise<boolean> {
    return (await this.run("cancelOffer", { sessionId })) === true;
  }

  broadcast(options: Parameters<Plexus["broadcast"]>[0]): Promise<number> {
    return this.run("broadcast", options) as Promise<number>;
  }

  request<T = unknown>(options: Parameters<Plexus["request"]>[0]): Promise<T> {
    return this.run("request", options) as Promise<T>;
  }

  private run(op: Operation, args: unknown): Promise<unknown> {
    if (this.closed) return Promise.reject(new PlexusStateError("The tab has left the mesh"));
    const id = crypto.randomUUID();
    const requestTimeout = op === "request" ? (args as { timeout?: number }).timeout : undefined;
    const timeoutMs =
      requestTimeout === undefined
        ? this.operationTimeoutMs
        : Math.max(this.operationTimeoutMs, requestTimeout + REQUEST_MARGIN_MS);
    const result = this.pending.create(id, {
      timeoutMs,
      timeout: () => new PlexusTimeoutError(id, timeoutMs),
    });
    if (!this.post({ kind: "op", from: this.tabId, id, op, args })) {
      this.pending.reject(
        id,
        new PlexusStateError("The message could not be passed to the gateway tab"),
      );
    }
    return result;
  }

  private post(frame: SatelliteFrame): boolean {
    if (this.closed) return false;
    try {
      this.channel.post(frame);
      return true;
    } catch {
      return false;
    }
  }

  private publishHandlers(): void {
    const types = [...this.handlers].map(([type, declaration]) => ({ type, ...declaration }));
    this.post({ kind: "handlers", from: this.tabId, types });
  }

  private receive(frame: GatewayFrame): void {
    if (this.closed) return;
    switch (frame.kind) {
      case "nodes":
        this.nodes.next(frame.value);
        return;
      case "users":
        this.users.next(frame.value);
        return;
      case "capacity":
        this.capacity.next(frame.value);
        return;
      case "user":
        this.currentUser = frame.value;
        // Mon profil a changé : la façade relit `user` quand `users` émet.
        this.users.next({ ...this.users.getValue() });
        return;
      case "handlers":
        this.registry = frame.value;
        return;
      case "event":
        this.emit(frame.name, frame.payload);
        return;
      case "request":
        if (frame.to === this.tabId) this.answer(frame.id, frame.event);
        return;
      case "result": {
        if (frame.to !== this.tabId) return;
        if (frame.ok) this.pending.resolve(frame.id, frame.value);
        else this.pending.reject(frame.id, fromWireError(frame.error));
        return;
      }
      case "refused":
        if (frame.to !== this.tabId) return;
        this.handlers.delete(frame.type);
        this.onError.next({
          context: `handle ${frame.type}`,
          error: new PlexusStateError(frame.reason),
        });
        return;
      case "state":
        return;
    }
  }

  private emit(name: EventName, payload: unknown): void {
    switch (name) {
      case "message":
        this.onMessageReceived.next(payload as never);
        return;
      case "response":
        this.onResponse.next(payload as never);
        return;
      case "dropped":
        this.onMessageDropped.next(payload as never);
        return;
      case "violation":
        this.onRouteViolation.next(payload as never);
        return;
      case "session":
        this.onSessionSettled.next(payload as never);
        return;
      case "error": {
        const { context, error } = payload as { context: string; error: WireError };
        this.onError.next({ context, error: fromWireError(error) });
        return;
      }
    }
  }

  private answer(id: string, event: Extract<GatewayFrame, { kind: "request" }>["event"]): void {
    let answered = false;
    const settle = (ok: boolean, body: unknown) => {
      if (answered) return;
      answered = true;
      if (!this.post({ kind: "reply", from: this.tabId, id, ok, body })) {
        this.post({
          kind: "reply",
          from: this.tabId,
          id,
          ok: false,
          body: { error: "UNCLONEABLE" },
        });
      }
    };
    this.onRequest.next({
      ...event,
      reply: (body) => settle(true, body),
      fail: (payload) => settle(false, payload),
    });
  }
}
