import { Observable, ObservableValue } from "@efficimo/observable";
import type { BeaconProvider, PresenceEntry, SignalMessage } from "./beacon/BeaconProvider.js";
import {
  PlexusNoRouteError,
  PlexusRemoteError,
  PlexusStateError,
  PlexusTimeoutError,
} from "./errors.js";
import { canonicalBytes } from "./identity/encoding.js";
import { PlexusIdentity, type PublicKeyJwk } from "./identity/PlexusIdentity.js";
import type { ReadonlyObservable, ReadonlyObservableValue } from "./observable.js";
import { Scheduler } from "./scheduler/Scheduler.js";
import type {
  PeerLink,
  PeerTransport,
  PendingAnswer,
  PendingOffer,
} from "./transport/PeerTransport.js";
import { WebRtcTransport } from "./transport/WebRtcTransport.js";
import type { Capacity, NodeEntry, PlexusConfig, PlexusEnvelope, Stamps } from "./types.js";

const DEFAULT_MAX_HOPS = 16;

interface ResolvedConfig {
  maxDirect: number;
  announceIntervalMs: number;
  discoveryIntervalMs: number;
  signalPollIntervalMs: number;
  connectTimeoutMs: number;
  retryDelayMs: number;
  requestTimeoutMs: number;
}

/** Connexion en cours d'établissement avec un pair. */
interface PendingConnection {
  sessionId: string;
  instanceId: string;
  publicKey: PublicKeyJwk;
  userId: string;
  startedAt: number;
  offer?: PendingOffer;
  answer?: PendingAnswer;
}

interface PendingRequest {
  resolve(body: unknown): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
  sentAt: number;
}

interface Peer {
  link: PeerLink;
  instanceId: string;
  publicKey: PublicKeyJwk;
  userId: string;
  lastSeen: number;
  unsubscribe(): void;
}

/**
 * Nœud du maillage Plexus.
 *
 * État actuel : découverte via le lobby, connexions WebRTC directes, échange de messages avec les
 * pairs directs. Le routage multi-sauts, le gateway entre onglets et le chiffrement viendront ensuite.
 */
export class Plexus {
  readonly identity: PlexusIdentity;
  readonly userId: string;
  /** Renouvelé à chaque instance : distingue un nœud redémarré sous le même `nodeId`. */
  readonly instanceId = crypto.randomUUID();

  readonly nodes: ReadonlyObservableValue<Record<string, NodeEntry>>;
  readonly capacity: ReadonlyObservableValue<Capacity>;

  readonly onPeerConnecting: ReadonlyObservable<{ nodeId: string }>;
  readonly onPeerConnected: ReadonlyObservable<{ nodeId: string; userId: string }>;
  /** Un pair direct a été perdu, ou une tentative de connexion a échoué (`reason`). */
  readonly onPeerLost: ReadonlyObservable<{ nodeId: string; reason: string }>;
  readonly onMessageReceived: ReadonlyObservable<{ stamps: Stamps; body: unknown }>;
  readonly onRequest: ReadonlyObservable<{
    stamps: Stamps;
    body: unknown;
    reply(body: unknown): void;
    fail(payload: unknown): void;
  }>;
  readonly onResponse: ReadonlyObservable<{
    requestId: string;
    stamps: Stamps;
    body: unknown;
    latency: number;
  }>;
  /** Erreur interne non fatale (lobby injoignable, message illisible…). */
  readonly onError: ReadonlyObservable<{ context: string; error: unknown }>;

  private readonly beacon: BeaconProvider;
  private readonly transport: PeerTransport;
  private readonly config: ResolvedConfig;
  private readonly scheduler: Scheduler;

  private readonly peers = new Map<string, Peer>();
  private readonly connecting = new Map<string, PendingConnection>();
  private readonly retryAfter = new Map<string, number>();
  private readonly pendingRequests = new Map<string, PendingRequest>();
  /** Dernière signature de présence vérifiée par nœud, pour ne pas revérifier à chaque tour. */
  private readonly verifiedPresence = new Map<string, string>();
  private joined = false;

  private readonly nodes$ = new ObservableValue<Record<string, NodeEntry>>({});
  private readonly capacity$: ObservableValue<Capacity>;
  private readonly peerConnecting$ = new Observable<{ nodeId: string }>();
  private readonly peerConnected$ = new Observable<{ nodeId: string; userId: string }>();
  private readonly peerLost$ = new Observable<{ nodeId: string; reason: string }>();
  private readonly messageReceived$ = new Observable<{ stamps: Stamps; body: unknown }>();
  private readonly request$ = new Observable<{
    stamps: Stamps;
    body: unknown;
    reply(body: unknown): void;
    fail(payload: unknown): void;
  }>();
  private readonly response$ = new Observable<{
    requestId: string;
    stamps: Stamps;
    body: unknown;
    latency: number;
  }>();
  private readonly error$ = new Observable<{ context: string; error: unknown }>();

  constructor(config: PlexusConfig) {
    if (typeof config.identity?.sign !== "function" || !config.identity.nodeId) {
      throw new TypeError("identity must be a PlexusIdentity");
    }
    this.identity = config.identity;
    this.userId = config.userId;
    this.beacon = config.beacon;
    this.transport = config.transport ?? new WebRtcTransport({ iceServers: config.iceServers });
    this.config = {
      maxDirect: config.maxDirect ?? 8,
      announceIntervalMs: config.announceIntervalMs ?? 20_000,
      discoveryIntervalMs: config.discoveryIntervalMs ?? 3_000,
      signalPollIntervalMs: config.signalPollIntervalMs ?? 1_000,
      connectTimeoutMs: config.connectTimeoutMs ?? 20_000,
      retryDelayMs: config.retryDelayMs ?? 30_000,
      requestTimeoutMs: config.requestTimeoutMs ?? 10_000,
    };
    this.capacity$ = new ObservableValue<Capacity>({
      maxDirect: this.config.maxDirect,
      freeSlots: this.config.maxDirect,
    });

    this.nodes = this.nodes$;
    this.capacity = this.capacity$;
    this.onPeerConnecting = this.peerConnecting$;
    this.onPeerConnected = this.peerConnected$;
    this.onPeerLost = this.peerLost$;
    this.onMessageReceived = this.messageReceived$;
    this.onRequest = this.request$;
    this.onResponse = this.response$;
    this.onError = this.error$;

    this.scheduler = new Scheduler((task, error) => this.error$.next({ context: task, error }))
      .every("announce", this.config.announceIntervalMs, () => this.announce())
      .every("discover", this.config.discoveryIntervalMs, () => this.discover())
      .every("signals", this.config.signalPollIntervalMs, () => this.pollSignals())
      .every("sweep", 1_000, () => this.sweep());
  }

  get nodeId(): string {
    return this.identity.nodeId;
  }

  get isJoined(): boolean {
    return this.joined;
  }

  /** Publie le nœud dans le lobby et commence à se connecter aux autres. */
  async join(): Promise<void> {
    if (this.joined) return;
    await this.announce();
    this.joined = true;
    this.scheduler.start();
  }

  /** Retire le nœud du lobby et ferme toutes les connexions. */
  async leave(): Promise<void> {
    if (!this.joined) return;
    this.joined = false;
    this.scheduler.stop();
    for (const nodeId of [...this.connecting.keys()]) this.abortConnection(nodeId, "left");
    for (const peer of [...this.peers.values()]) peer.link.close();
    for (const [requestId, pending] of this.pendingRequests) {
      clearTimeout(pending.timer);
      pending.reject(new PlexusStateError(`Node left before request ${requestId} completed`));
    }
    this.pendingRequests.clear();
    try {
      await this.beacon.withdraw(this.nodeId);
    } catch (error) {
      this.error$.next({ context: "withdraw", error });
    }
  }

  /** Envoie un message à un pair direct. Lève `PlexusNoRouteError` s'il n'est pas connecté. */
  async send(options: { to: string; type: string; body?: unknown }): Promise<void> {
    this.transmit(options.to, this.envelope({ to: options.to, type: options.type }, options.body));
  }

  /** Envoie un message à tous les pairs directs. Retourne le nombre de pairs atteints. */
  async broadcast(options: { type: string; body?: unknown }): Promise<number> {
    this.assertJoined();
    const envelope = this.envelope({ to: "broadcast", type: options.type }, options.body);
    let reached = 0;
    for (const nodeId of [...this.peers.keys()]) {
      try {
        this.transmit(nodeId, envelope);
        reached++;
      } catch (error) {
        this.error$.next({ context: "broadcast", error });
      }
    }
    return reached;
  }

  /** Envoie une requête et attend la réponse du pair (`onRequest` côté distant). */
  async request<T = unknown>(options: {
    to: string;
    type: string;
    body?: unknown;
    timeout?: number;
  }): Promise<T> {
    const requestId = crypto.randomUUID();
    const timeoutMs = options.timeout ?? this.config.requestTimeoutMs;
    const envelope = this.envelope({ to: options.to, type: options.type, requestId }, options.body);
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRequests.delete(requestId);
        reject(new PlexusTimeoutError(requestId, timeoutMs));
      }, timeoutMs);
      this.pendingRequests.set(requestId, {
        resolve: (body) => resolve(body as T),
        reject,
        timer,
        sentAt: Date.now(),
      });
      try {
        this.transmit(options.to, envelope);
      } catch (error) {
        clearTimeout(timer);
        this.pendingRequests.delete(requestId);
        reject(error);
      }
    });
  }

  // --- Lobby ---

  private freeSlots(): number {
    return Math.max(0, this.config.maxDirect - this.peers.size - this.connecting.size);
  }

  private async announce(): Promise<void> {
    const entry = {
      nodeId: this.nodeId,
      instanceId: this.instanceId,
      userId: this.userId,
      freeSlots: this.freeSlots(),
      publishedAt: Date.now(),
    };
    await this.beacon.announce({
      ...entry,
      publicKey: this.identity.publicKey,
      signature: await this.identity.sign(presenceBytes(entry)),
    });
  }

  /** Une présence n'est retenue que si elle est signée par la clé dont son `nodeId` est l'empreinte. */
  private async isAuthentic(entry: PresenceEntry): Promise<boolean> {
    if (this.verifiedPresence.get(entry.nodeId) === entry.signature) return true;
    const valid =
      typeof entry.signature === "string" &&
      (await PlexusIdentity.nodeIdOf(entry.publicKey).catch(() => null)) === entry.nodeId &&
      (await PlexusIdentity.verify(entry.publicKey, presenceBytes(entry), entry.signature));
    if (valid) this.verifiedPresence.set(entry.nodeId, entry.signature);
    return valid;
  }

  /** Propose une connexion aux pairs du lobby. Seul le plus petit `nodeId` d'une paire initie. */
  private async discover(): Promise<void> {
    if (!this.joined) return;
    const entries = await this.beacon.list();
    const now = Date.now();
    for (const entry of entries) {
      const id = entry.nodeId;
      if (id === this.nodeId || !(await this.isAuthentic(entry))) continue;
      // Le pair a redémarré : notre lien vers l'ancienne instance est mort, même s'il paraît ouvert.
      const peer = this.peers.get(id);
      if (peer && peer.instanceId !== entry.instanceId) peer.link.close();
      if (this.freeSlots() === 0) return;
      if (this.peers.has(id) || this.connecting.has(id)) continue;
      if (!(this.nodeId < id) || entry.freeSlots <= 0) continue;
      if ((this.retryAfter.get(id) ?? 0) > now) continue;
      void this.initiate(id, entry.instanceId, entry.userId, entry.publicKey);
    }
  }

  private async initiate(
    remoteId: string,
    instanceId: string,
    userId: string,
    publicKey: PublicKeyJwk,
  ): Promise<void> {
    const sessionId = crypto.randomUUID();
    this.startConnecting(remoteId, {
      sessionId,
      instanceId,
      userId,
      publicKey,
      startedAt: Date.now(),
    });
    try {
      const offer = await this.transport.createOffer(remoteId);
      const pending = this.connecting.get(remoteId);
      if (pending?.sessionId !== sessionId) {
        offer.cancel();
        return;
      }
      pending.offer = offer;
      await this.beacon.signal(await this.signalTo(remoteId, sessionId, "offer", offer.sdp));
    } catch (error) {
      this.failConnection(remoteId, sessionId, error);
    }
  }

  private async pollSignals(): Promise<void> {
    if (!this.joined) return;
    const messages = await this.beacon.drainSignals(this.nodeId);
    for (const message of messages) {
      if (message.to !== this.nodeId || message.from === this.nodeId) continue;
      if (!(await isAuthenticSignal(message))) {
        this.error$.next({
          context: "signal",
          error: new Error(`Rejected unauthenticated signal claiming to come from ${message.from}`),
        });
        continue;
      }
      if (message.kind === "offer") void this.handleOffer(message);
      else if (message.kind === "answer") void this.handleAnswer(message);
      else this.handleReject(message);
    }
  }

  private async handleOffer(message: SignalMessage): Promise<void> {
    const { from, sessionId } = message;
    if (!message.sdp) return;
    // Un pair qui revient (onglet rechargé, même nodeId) remplace l'ancien lien, peut-être mort.
    this.peers.get(from)?.link.close();
    if (this.connecting.has(from)) this.abortConnection(from, "superseded");
    if (this.freeSlots() === 0) {
      await this.beacon.signal(await this.signalTo(from, sessionId, "reject"));
      return;
    }
    this.startConnecting(from, {
      sessionId,
      instanceId: message.fromInstanceId,
      userId: message.fromUserId,
      publicKey: message.publicKey,
      startedAt: Date.now(),
    });
    try {
      const answer = await this.transport.acceptOffer(from, message.sdp);
      const pending = this.connecting.get(from);
      if (pending?.sessionId !== sessionId) {
        answer.cancel();
        return;
      }
      pending.answer = answer;
      await this.beacon.signal(await this.signalTo(from, sessionId, "answer", answer.sdp));
      this.openLink(from, sessionId, await answer.link);
    } catch (error) {
      this.failConnection(from, sessionId, error);
    }
  }

  private async handleAnswer(message: SignalMessage): Promise<void> {
    const pending = this.connecting.get(message.from);
    if (!pending?.offer || pending.sessionId !== message.sessionId || !message.sdp) return;
    try {
      this.openLink(message.from, message.sessionId, await pending.offer.complete(message.sdp));
    } catch (error) {
      this.failConnection(message.from, message.sessionId, error);
    }
  }

  private handleReject(message: SignalMessage): void {
    const pending = this.connecting.get(message.from);
    if (pending?.sessionId !== message.sessionId) return;
    this.failConnection(message.from, message.sessionId, new Error("rejected"));
  }

  private async signalTo(
    to: string,
    sessionId: string,
    kind: SignalMessage["kind"],
    sdp?: string,
  ): Promise<SignalMessage> {
    const unsigned = {
      from: this.nodeId,
      fromInstanceId: this.instanceId,
      fromUserId: this.userId,
      to,
      sessionId,
      kind,
      sdp,
      sentAt: Date.now(),
    };
    return {
      ...unsigned,
      publicKey: this.identity.publicKey,
      signature: await this.identity.sign(signalBytes(unsigned)),
    };
  }

  // --- Cycle de vie des connexions ---

  private startConnecting(nodeId: string, pending: PendingConnection): void {
    this.connecting.set(nodeId, pending);
    this.peerConnecting$.next({ nodeId });
    this.publishState();
  }

  /** Abandonne les connexions qui ne se sont pas ouvertes à temps. */
  private sweep(): void {
    const deadline = Date.now() - this.config.connectTimeoutMs;
    for (const [nodeId, pending] of this.connecting) {
      if (pending.startedAt < deadline) {
        this.failConnection(nodeId, pending.sessionId, new Error("connection timed out"));
      }
    }
  }

  private failConnection(nodeId: string, sessionId: string, error: unknown): void {
    if (this.connecting.get(nodeId)?.sessionId !== sessionId) return;
    this.retryAfter.set(nodeId, Date.now() + this.config.retryDelayMs);
    this.abortConnection(nodeId, error instanceof Error ? error.message : String(error));
  }

  private abortConnection(nodeId: string, reason: string): void {
    const pending = this.connecting.get(nodeId);
    if (!pending) return;
    this.connecting.delete(nodeId);
    pending.offer?.cancel();
    pending.answer?.cancel();
    this.peerLost$.next({ nodeId, reason });
    this.publishState();
  }

  private openLink(nodeId: string, sessionId: string, link: PeerLink): void {
    const pending = this.connecting.get(nodeId);
    if (!this.joined || pending?.sessionId !== sessionId) {
      link.close();
      return;
    }
    this.connecting.delete(nodeId);
    this.retryAfter.delete(nodeId);
    const messages = link.onMessage.subscribe((data) => this.receive(nodeId, data));
    const closes = link.onClose.subscribe(() => this.closeLink(nodeId, link));
    this.peers.set(nodeId, {
      link,
      instanceId: pending.instanceId,
      publicKey: pending.publicKey,
      userId: pending.userId,
      lastSeen: Date.now(),
      unsubscribe: () => {
        messages.unsubscribe();
        closes.unsubscribe();
      },
    });
    this.peerConnected$.next({ nodeId, userId: pending.userId });
    this.publishState();
  }

  private closeLink(nodeId: string, link: PeerLink): void {
    const peer = this.peers.get(nodeId);
    if (peer?.link !== link) return;
    peer.unsubscribe();
    this.peers.delete(nodeId);
    this.peerLost$.next({ nodeId, reason: "link closed" });
    this.publishState();
  }

  private publishState(): void {
    const nodes: Record<string, NodeEntry> = {};
    for (const [nodeId, pending] of this.connecting) {
      nodes[nodeId] = {
        nodeId,
        userId: pending.userId,
        distance: 1,
        state: "connecting",
        lastSeen: pending.startedAt,
        publicKey: pending.publicKey,
      };
    }
    for (const [nodeId, peer] of this.peers) {
      nodes[nodeId] = {
        nodeId,
        userId: peer.userId,
        distance: 1,
        state: "connected",
        lastSeen: peer.lastSeen,
        publicKey: peer.publicKey,
      };
    }
    this.nodes$.next(nodes);
    this.capacity$.next({ maxDirect: this.config.maxDirect, freeSlots: this.freeSlots() });
  }

  // --- Messages ---

  private envelope(stamps: Omit<Stamps, "from">, body: unknown): PlexusEnvelope {
    return {
      msgId: crypto.randomUUID(),
      maxHops: DEFAULT_MAX_HOPS,
      hops: [this.nodeId],
      emitAt: Date.now(),
      stamps: { from: this.nodeId, ...stamps },
      body,
    };
  }

  private transmit(nodeId: string, envelope: PlexusEnvelope): void {
    this.assertJoined();
    const peer = this.peers.get(nodeId);
    if (!peer) throw new PlexusNoRouteError(nodeId);
    peer.link.send(JSON.stringify(envelope));
  }

  private receive(from: string, data: string): void {
    let envelope: PlexusEnvelope;
    try {
      envelope = JSON.parse(data) as PlexusEnvelope;
      if (typeof envelope?.stamps?.type !== "string") throw new Error("missing stamps");
    } catch (error) {
      this.error$.next({ context: `receive from ${from}`, error });
      return;
    }
    const peer = this.peers.get(from);
    if (peer) peer.lastSeen = Date.now();
    // Sur un lien direct, l'expéditeur est le pair : on ne fait pas confiance au champ déclaré.
    const stamps: Stamps = { ...envelope.stamps, from };

    if (stamps.replyTo) {
      this.handleResponse(stamps, envelope.body);
    } else if (stamps.requestId) {
      this.handleRequest(stamps, envelope.body);
    } else {
      this.messageReceived$.next({ stamps, body: envelope.body });
    }
  }

  private handleRequest(stamps: Stamps, body: unknown): void {
    const requestId = stamps.requestId as string;
    let answered = false;
    const respond = (responseBody: unknown, error: boolean) => {
      if (answered) return;
      answered = true;
      const response = this.envelope(
        { to: stamps.from, type: stamps.type, replyTo: requestId, ...(error && { error }) },
        responseBody,
      );
      try {
        this.transmit(stamps.from, response);
      } catch (cause) {
        this.error$.next({ context: `reply to ${stamps.from}`, error: cause });
      }
    };
    this.request$.next({
      stamps,
      body,
      reply: (responseBody) => respond(responseBody, false),
      fail: (payload) => respond(payload, true),
    });
  }

  private handleResponse(stamps: Stamps, body: unknown): void {
    const requestId = stamps.replyTo as string;
    const pending = this.pendingRequests.get(requestId);
    if (!pending) return;
    this.pendingRequests.delete(requestId);
    clearTimeout(pending.timer);
    if (stamps.error) {
      pending.reject(new PlexusRemoteError(requestId, body));
      return;
    }
    pending.resolve(body);
    this.response$.next({ requestId, stamps, body, latency: Date.now() - pending.sentAt });
  }

  private assertJoined(): void {
    if (!this.joined) throw new PlexusStateError("Call join() before sending messages");
  }
}

type UnsignedPresence = Omit<PresenceEntry, "publicKey" | "signature">;
type UnsignedSignal = Omit<SignalMessage, "publicKey" | "signature">;

function presenceBytes(entry: UnsignedPresence): Uint8Array<ArrayBuffer> {
  return canonicalBytes([
    "plexus-presence",
    entry.nodeId,
    entry.instanceId,
    entry.userId,
    entry.freeSlots,
    entry.publishedAt,
  ]);
}

function signalBytes(message: UnsignedSignal): Uint8Array<ArrayBuffer> {
  return canonicalBytes([
    "plexus-signal",
    message.from,
    message.fromInstanceId,
    message.fromUserId,
    message.to,
    message.sessionId,
    message.kind,
    message.sdp ?? "",
    message.sentAt,
  ]);
}

/** Un signal n'est traité que s'il est signé par la clé dont `from` est l'empreinte. */
async function isAuthenticSignal(message: SignalMessage): Promise<boolean> {
  if (typeof message.signature !== "string" || !message.publicKey) return false;
  const nodeId = await PlexusIdentity.nodeIdOf(message.publicKey).catch(() => null);
  return (
    nodeId === message.from &&
    (await PlexusIdentity.verify(message.publicKey, signalBytes(message), message.signature))
  );
}
