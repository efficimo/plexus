import { DeferredMap } from "@efficimo/deferred-promise";
import { Observable, ObservableValue } from "@efficimo/observable";
import * as z from "zod/mini";
import { type ConnectOptions, connect } from "./api/connect.js";
import type { Mesh } from "./api/Mesh.js";
import {
  PlexusIdentityError,
  PlexusNoRouteError,
  PlexusRemoteError,
  PlexusStateError,
  PlexusTimeoutError,
} from "./errors.js";
import { canonicalBytes } from "./identity/encoding.js";
import { PlexusIdentity, type PublicKeyJwk } from "./identity/PlexusIdentity.js";
import {
  type PlexusUser,
  summarize,
  type UserProfile,
  type UserSummary,
  UserVerifier,
} from "./identity/user.js";
import {
  DEFAULT_LOBBY_INTERVALS,
  type Lobby,
  type PresenceEntry,
  type SignalMessage,
} from "./lobby/Lobby.js";
import { ExpiringMap, SeenMessages } from "./messaging/dedup.js";
import {
  attestHop,
  checkAvoid,
  Fingerprints,
  openEnvelope,
  signEnvelope,
  verifyEnvelope,
  verifyHops,
} from "./messaging/envelope.js";
import { PendingQueue } from "./messaging/PendingQueue.js";
import type { ReadonlyObservable, ReadonlyObservableValue } from "./observable.js";
import { type Rate, RateLimiter, type Refusal, resolveRate, type TypeRate } from "./rate/limits.js";
import { SendPacer } from "./rate/pacer.js";
import { AdvertVerifier, createAdvert, type RouteAdvert } from "./routing/advert.js";
import { type RouteOffer, Router } from "./routing/Router.js";
import { Scheduler } from "./scheduler/Scheduler.js";
import { MalformedSignal } from "./signaling/bytes.js";
import {
  AppCarrier,
  type Candidate,
  LobbyCarrier,
  MeshCarrier,
  type SignalCarrier,
} from "./signaling/carrier.js";
import {
  assertReady,
  LinkFrames,
  type LinkRole,
  present,
  READY,
  recognize,
  type Transcript,
} from "./signaling/identify.js";
import {
  assertFresh,
  decodeInvitation,
  encodeMinimalAnswer,
  encodeMinimalOffer,
  encodeSigned,
  type MinimalAnswer,
  type MinimalOffer,
  offerTag,
  type SignedSignal,
  verifySigned,
} from "./signaling/invitation.js";
import { type Remote, type Session, Sessions } from "./signaling/sessions.js";
import type { PeerLink, PeerTransport } from "./transport/PeerTransport.js";
import { WebRtcTransport } from "./transport/WebRtcTransport.js";
import type {
  AcceptedSignal,
  AcceptSignalOptions,
  Capacity,
  CreatedOffer,
  CreateOfferOptions,
  DropReason,
  MessageRoute,
  NodeEntry,
  PeerCandidate,
  PlexusConfig,
  PlexusEnvelope,
  SessionSettled,
  Stamps,
  UserEntry,
} from "./types.js";
import {
  type AnnouncedLimits,
  AnnouncedLimitsSchema,
  ControlFrameSchema,
  MAX_SLOW_DOWN_MS,
  PlexusEnvelopeSchema,
  PresenceEntrySchema,
  SignalMessageSchema,
} from "./wire.js";

const BROADCAST = "broadcast";
/** Regroupement des annonces de route incrémentales envoyées aux voisins. */
const ROUTE_FLUSH_DELAY_MS = 50;
/** Plafond des tables tenues par nœud vu dans le lobby (présences vérifiées, relances). */
const MAX_KNOWN_NODES = 10_000;
/** Une présence vérifiée est retenue le temps de ce nombre d'annonces. */
const PRESENCE_MEMORY_ANNOUNCES = 3;

/** Trame de contrôle du routage, échangée seulement entre voisins directs. */
type ControlFrame = z.infer<typeof ControlFrameSchema>;

/**
 * Message de ce nœud pas encore signé. Son corps est chiffré pour la clé du destinataire, connue
 * seulement avec une route : un message en attente de route reste à l'état de brouillon.
 */
interface Draft {
  stamps: Stamps;
  body: unknown;
  avoid: string[];
}

/** En file d'attente : un brouillon de ce nœud, ou un message signé à relayer. */
type Outgoing = Draft | PlexusEnvelope;

const isEnvelope = (item: Outgoing): item is PlexusEnvelope => "signature" in item;

interface ResolvedConfig {
  maxDirect: number;
  announceIntervalMs: number;
  discoveryIntervalMs: number;
  signalPollIntervalMs: number;
  connectTimeoutMs: number;
  retryDelayMs: number;
  requestTimeoutMs: number;
  routeAdvertIntervalMs: number;
  maxHops: number;
  pendingTtlMs: number;
  replayWindowMs: number;
}

/** Une requête en attente : seul `to` peut y répondre ; `sentAt` donne la latence. */
interface PendingRequest {
  to: string;
  sentAt: number;
}

interface Peer {
  link: PeerLink;
  instanceId: string;
  publicKey: PublicKeyJwk;
  user: PlexusUser;
  lastSeen: number;
  /** Ouverture du lien : un utilisateur cesse d'être étranger après `rate.strangerMs`. */
  since: number;
  /** Publie l'état quand le lien atteint `rate.strangerMs` (confiance acquise). */
  trustTimer?: ReturnType<typeof setTimeout>;
  /** Ce que ce voisin accepte de moi (trame `limits`), une fois reçu. */
  limits?: LinkLimits;
  unsubscribe(): void;
}

/** Ce qu'un voisin direct accepte de moi, annoncé par sa trame `limits`. */
interface LinkLimits {
  perLink: Rate;
  broadcasts: Rate;
  /** Ses limites par origine pour mon utilisateur, quand il m'accorde une surcharge. */
  origin?: AnnouncedLimits;
}

/** Type réservé : « quelles limites m'appliques-tu ? », posé par un émetteur dont la file attend. */
export const LIMITS_REQUEST = "plexus:limits";
/** Type réservé : un signal WebRTC (offre, réponse, refus) porté par le maillage. */
export const SIGNAL_MESSAGE = "plexus:signal";
/** Signaux acceptés d'un même nœud par le maillage, par `SIGNAL_WINDOW_MS`. */
const MAX_SIGNALS_PER_NODE = 8;
const SIGNAL_WINDOW_MS = 10_000;
/** Validité par défaut, et maximale, d'une offre remise à l'application. */
const DEFAULT_OFFER_TTL_MS = 10 * 60_000;
const MAX_OFFER_TTL_MS = 60 * 60_000;
/** Offres remises à l'application et pas encore répondues, au plus ; de même pour les réponses. */
const MAX_APP_OFFERS = 8;
/** Une récidive : `MAX_LINK_STRIKES` secondes de dépassement de la limite par lien dans la fenêtre. */
const MAX_LINK_STRIKES = 3;
const STRIKE_WINDOW_MS = 60_000;
/** Durée de vie d'une réponse à `plexus:limits`. */
const LIMITS_ANSWER_MS = 5 * 60_000;
/** Sans réponse à `plexus:limits`, la question est reposée après ce délai. */
const LIMITS_RETRY_MS = 30_000;

/** Une offre reçue, quel que soit son porteur. */
type IncomingOffer = Pick<
  SignalMessage,
  "from" | "fromInstanceId" | "fromUser" | "publicKey" | "sessionId" | "sdp"
>;

/** Ce qu'il faut pour répondre à une offre par le chemin qui l'a apportée. */
interface OfferReply {
  carrier: Session["carrier"];
  /** Délai laissé au lien pour s'ouvrir. */
  deadline: number;
  answer(sdp: string): Promise<void>;
  reject(): Promise<void>;
}

/** Une requête reçue garde sa place parmi les requêtes en cours au plus ce temps. */
const REQUEST_SLOT_MS = 60_000;

/**
 * Nœud du maillage Plexus.
 *
 * Découverte via le lobby, connexions WebRTC directes, routage multi-sauts à vecteur de distances
 * (annonces signées par la destination), messages signés par leur émetteur d'origine et chiffrés
 * de bout en bout pour leur destinataire. Le gateway entre onglets viendra ensuite.
 */
export class Plexus {
  /**
   * Rejoint le maillage en quelques lignes : clés utilisateur et de nœud rechargées ou créées,
   * stockage choisi, profil signé, entrée dans le maillage. Chaque décision se remplace par une
   * option. Retourne un `Mesh`, la façade de l'application.
   *
   * Sans lobby (`Plexus.connect(options)`), le nœud est seul jusqu'à un premier lien ouvert
   * autrement ; il se relie ensuite aux autres par le maillage.
   */
  static connect(options?: ConnectOptions): Promise<Mesh>;
  static connect(lobby: Lobby, options?: ConnectOptions): Promise<Mesh>;
  static connect(first?: Lobby | ConnectOptions, options?: ConnectOptions): Promise<Mesh> {
    return isLobby(first) ? connect(first, options) : connect(undefined, first ?? options);
  }

  readonly identity: PlexusIdentity;
  /** Renouvelé à chaque instance : distingue un nœud redémarré sous le même `nodeId`. */
  readonly instanceId = crypto.randomUUID();

  /** Nœuds connus, directs ou relayés. */
  readonly nodes: ReadonlyObservableValue<Record<string, NodeEntry>>;
  /** Utilisateurs connus et leurs nœuds (ce nœud exclu). */
  readonly users: ReadonlyObservableValue<Record<string, UserEntry>>;
  readonly capacity: ReadonlyObservableValue<Capacity>;

  readonly onPeerConnecting: ReadonlyObservable<{ nodeId: string }>;
  readonly onPeerConnected: ReadonlyObservable<{ nodeId: string; userId: string }>;
  /** Un pair direct a été perdu, ou une tentative de connexion a échoué (`reason`). */
  readonly onPeerLost: ReadonlyObservable<{ nodeId: string; reason: string }>;
  /**
   * `user` : utilisateur vérifié de l'émetteur, s'il est connu (jamais lu dans le message).
   * `route` : relais traversés (vérifiés), nœuds à éviter demandés par l'émetteur et ceux traversés.
   */
  readonly onMessageReceived: ReadonlyObservable<{
    stamps: Stamps;
    body: unknown;
    user?: UserSummary;
    route: MessageRoute;
  }>;
  readonly onRequest: ReadonlyObservable<{
    stamps: Stamps;
    body: unknown;
    user?: UserSummary;
    route: MessageRoute;
    reply(body: unknown): void;
    fail(payload: unknown): void;
  }>;
  readonly onResponse: ReadonlyObservable<{
    requestId: string;
    stamps: Stamps;
    body: unknown;
    latency: number;
    route: MessageRoute;
  }>;
  /**
   * Un message arrivé à destination est passé par un nœud que son émetteur demandait d'éviter
   * (`crossed`). Il est livré quand même : à l'application d'en tirer les conséquences.
   */
  readonly onRouteViolation: ReadonlyObservable<{ envelope: PlexusEnvelope; route: MessageRoute }>;
  /** Message abandonné par ce nœud, émis par lui ou relayé (`reason`). */
  readonly onMessageDropped: ReadonlyObservable<{
    stamps: Stamps;
    /** Absente pour un message de ce nœud abandonné avant d'avoir été chiffré et signé. */
    envelope?: PlexusEnvelope;
    reason: DropReason;
  }>;
  /** Erreur interne non fatale (lobby injoignable, message rejeté…). */
  readonly onError: ReadonlyObservable<{ context: string; error: unknown }>;
  /** Fin d'une session portée par l'application (`createOffer`, `acceptSignal`). */
  readonly onSessionSettled: ReadonlyObservable<SessionSettled>;

  private readonly lobby?: Lobby;
  private readonly transport: PeerTransport;
  private readonly config: ResolvedConfig;
  private readonly scheduler: Scheduler;
  private readonly acceptPeer?: PlexusConfig["acceptPeer"];
  private readonly onUserChange?: PlexusConfig["onUserChange"];

  private readonly peers = new Map<string, Peer>();
  /** Connexions en cours d'établissement, quel que soit le porteur de leurs signaux. */
  private readonly sessions = new Sessions();
  private readonly lobbyCarrier?: LobbyCarrier;
  private readonly meshCarrier?: MeshCarrier;
  /** Signaux reçus par le maillage, par nœud émetteur, dans la fenêtre en cours. */
  private readonly signalCounts = new ExpiringMap<{ count: number }>({
    maxEntries: MAX_KNOWN_NODES,
  });
  /** Une proposition de liens aux nœuds découverts par l'unique voisin est en cours. */
  private reachingOut = false;
  /** Nœuds à ne pas relancer avant l'échéance (connexion échouée). */
  private readonly retryAfter = new ExpiringMap<true>({ maxEntries: MAX_KNOWN_NODES });
  /** Réponses attendues, par `requestId`, chacune avec son délai. */
  private readonly replies = new DeferredMap<string, unknown>();
  private readonly pendingRequests = new Map<string, PendingRequest>();
  /**
   * Dernière signature de présence vérifiée par nœud, pour ne pas revérifier à chaque tour.
   * Oubliée après quelques annonces : un nœud parti ne la renouvelle plus.
   */
  private readonly verifiedPresence = new ExpiringMap<string>({ maxEntries: MAX_KNOWN_NODES });
  private readonly router: Router;
  private readonly userVerifier = new UserVerifier();
  private readonly adverts = new AdvertVerifier(this.userVerifier);
  private currentUser: PlexusUser;
  private readonly pending = new PendingQueue<Outgoing>();
  private readonly seen: SeenMessages;
  /** Messages porteurs d'un `dedupId` déjà livrés, par émetteur logique. */
  private readonly dedupMessages: ExpiringMap<true>;
  /** Requêtes porteuses d'un `dedupId` : leur réponse, rejouée pour chaque copie. */
  private readonly dedupRequests: ExpiringMap<DedupRequest>;
  private lastOverflowReport = 0;
  private readonly limiter?: RateLimiter;
  /** File de l'émetteur, réglée sur les limites annoncées par les pairs. */
  private readonly pacer?: SendPacer;
  /** Réponses à `plexus:limits`, par destination (`null` : sa limite publique s'applique). */
  private readonly limitAnswers = new ExpiringMap<{ limits: AnnouncedLimits | null }>();
  /** Destinations à qui `plexus:limits` est en cours de demande. */
  private readonly askingLimits = new Set<string>();
  /** Dernier signalement de trames refusées, par voisin : un par seconde au plus. */
  private readonly linkReports = new Map<string, number>();
  /** Fenêtres d'une seconde où ce voisin a dépassé sa limite par lien, sur la dernière minute. */
  private readonly linkStrikes = new Map<string, number[]>();
  /** Dernier `slowDown` envoyé, par voisin : un par seconde au plus. */
  private readonly slowDowns = new Map<string, number>();
  /** Voisins refusés en lien direct après une récidive, jusqu'à l'échéance de `banMs`. */
  private readonly banned = new ExpiringMap<true>();
  private readonly fingerprints = new Fingerprints();
  /** Routes modifiées ou perdues depuis le dernier envoi incrémental aux voisins. */
  private readonly dirtyRoutes = new Set<string>();
  private readonly lostRoutes = new Set<string>();
  private flushTimer?: ReturnType<typeof setTimeout>;
  private seq = 0;
  private joined = false;

  private readonly nodes$ = new ObservableValue<Record<string, NodeEntry>>({});
  private readonly users$ = new ObservableValue<Record<string, UserEntry>>({});
  /** Utilisateurs dont la confiance a été acquise auparavant (`setKnownUsers`, le carnet). */
  private knownUsers = new Set<string>();
  private readonly capacity$: ObservableValue<Capacity>;
  private readonly peerConnecting$ = new Observable<{ nodeId: string }>();
  private readonly peerConnected$ = new Observable<{ nodeId: string; userId: string }>();
  private readonly peerLost$ = new Observable<{ nodeId: string; reason: string }>();
  private readonly messageReceived$ = new Observable<{
    stamps: Stamps;
    body: unknown;
    user?: UserSummary;
    route: MessageRoute;
  }>();
  private readonly request$ = new Observable<{
    stamps: Stamps;
    body: unknown;
    user?: UserSummary;
    route: MessageRoute;
    reply(body: unknown): void;
    fail(payload: unknown): void;
  }>();
  private readonly response$ = new Observable<{
    requestId: string;
    stamps: Stamps;
    body: unknown;
    latency: number;
    route: MessageRoute;
  }>();
  private readonly routeViolation$ = new Observable<{
    envelope: PlexusEnvelope;
    route: MessageRoute;
  }>();
  private readonly messageDropped$ = new Observable<{
    stamps: Stamps;
    envelope?: PlexusEnvelope;
    reason: DropReason;
  }>();
  private readonly error$ = new Observable<{ context: string; error: unknown }>();
  private readonly sessionSettled$ = new Observable<SessionSettled>();

  constructor(config: PlexusConfig) {
    if (typeof config.identity?.sign !== "function" || !config.identity.nodeId) {
      throw new TypeError("identity must be a PlexusIdentity");
    }
    this.identity = config.identity;
    if (config.user?.certificate?.nodeId !== this.identity.nodeId) {
      throw new TypeError("user.certificate must certify this node (createPlexusUser)");
    }
    this.currentUser = config.user;
    this.lobby = config.lobby;
    if (config.lobby) {
      this.lobbyCarrier = new LobbyCarrier(config.lobby, this.nodeId);
      this.listen(this.lobbyCarrier);
    }
    if (config.meshSignaling !== false) {
      this.meshCarrier = new MeshCarrier((message) =>
        this.emit({ to: message.to, type: SIGNAL_MESSAGE }, message),
      );
      this.listen(this.meshCarrier);
    }
    this.transport = config.transport ?? new WebRtcTransport({ iceServers: config.iceServers });
    this.config = {
      maxDirect: config.maxDirect ?? 8,
      ...DEFAULT_LOBBY_INTERVALS,
      ...definedOnly(config.lobby?.intervals ?? {}),
      connectTimeoutMs: config.connectTimeoutMs ?? 20_000,
      retryDelayMs: config.retryDelayMs ?? 30_000,
      requestTimeoutMs: config.requestTimeoutMs ?? 10_000,
      routeAdvertIntervalMs: config.routeAdvertIntervalMs ?? 10_000,
      maxHops: config.maxHops ?? 16,
      pendingTtlMs: config.pendingTtlMs ?? 30_000,
      replayWindowMs: config.replayWindowMs ?? 5 * 60_000,
    };
    this.acceptPeer = config.acceptPeer;
    this.onUserChange = config.onUserChange;
    const rate = resolveRate(config.rate);
    if (rate) {
      this.limiter = new RateLimiter(rate, Date.now, (peer, error) =>
        this.error$.next({ context: `rate.for ${peer.userId}`, error }),
      );
      this.pacer = new SendPacer(rate.queue, (lane) => this.paceWaiting(lane));
    }
    const onOverflow = () => this.reportDedupOverflow();
    this.seen = new SeenMessages(this.config.replayWindowMs, { onOverflow });
    this.dedupMessages = new ExpiringMap({ onOverflow });
    this.dedupRequests = new ExpiringMap({ onOverflow });
    this.router = new Router(this.identity.nodeId, { maxHops: this.config.maxHops });
    this.capacity$ = new ObservableValue<Capacity>({
      maxDirect: this.config.maxDirect,
      freeSlots: this.config.maxDirect,
    });

    this.nodes = this.nodes$;
    this.users = this.users$;
    this.capacity = this.capacity$;
    this.onPeerConnecting = this.peerConnecting$;
    this.onPeerConnected = this.peerConnected$;
    this.onPeerLost = this.peerLost$;
    this.onMessageReceived = this.messageReceived$;
    this.onRequest = this.request$;
    this.onResponse = this.response$;
    this.onMessageDropped = this.messageDropped$;
    this.onRouteViolation = this.routeViolation$;
    this.onError = this.error$;
    this.onSessionSettled = this.sessionSettled$;

    config.lobby?.errors?.subscribe((error) => this.error$.next({ context: "lobby", error }));

    this.scheduler = new Scheduler((task, error) => this.error$.next({ context: task, error }));
    if (config.lobby) {
      this.scheduler
        .every("announce", this.config.announceIntervalMs, () => this.announce())
        .every("signals", this.config.signalPollIntervalMs, () => this.pollSignals());
    }
    this.scheduler
      .every("discover", this.config.discoveryIntervalMs, () => this.discover())
      .every("routes", this.config.routeAdvertIntervalMs, () => this.advertise())
      .every("sweep", Math.min(1_000, this.config.routeAdvertIntervalMs), () => this.sweep());
  }

  get nodeId(): string {
    return this.identity.nodeId;
  }

  /** Utilisateur du nœud : empreinte de la clé utilisateur. */
  get userId(): string {
    return this.currentUser.certificate.userId;
  }

  get user(): PlexusUser {
    return this.currentUser;
  }

  /**
   * Publie un nouveau profil, signé par la clé de l'utilisateur (`signProfile`). Il remplace
   * l'ancien chez les autres nœuds par la présence et les annonces de route.
   */
  async updateProfile(profile: UserProfile): Promise<void> {
    const user = { certificate: this.currentUser.certificate, profile };
    if (!(await this.userVerifier.verify(user, this.nodeId))) {
      throw new PlexusIdentityError("The profile is not signed by this node's user");
    }
    if (profile.issuedAt < this.currentUser.profile.issuedAt) {
      throw new PlexusIdentityError("The profile is older than the current one");
    }
    this.setUser(user);
    if (!this.joined) return;
    await Promise.all([this.announce(), this.advertise()]);
  }

  /**
   * Limites par type déclarées là où ces types sont traités (option `rate` de `Mesh.handle`) :
   * elles l'emportent sur `rate.types` et sont annoncées aussitôt. Sans effet avec `rate: false`.
   */
  setTypeRates(rates: Record<string, TypeRate>): void {
    if (!this.limiter?.setHandlerRates(rates)) return;
    this.advertise().catch((error) => this.error$.next({ context: "advertise", error }));
  }

  /**
   * Utilisateurs dont la confiance a été acquise lors d'une session précédente (`trusted`, rangé
   * par le carnet) : ils ne sont pas étrangers, sans attendre `rate.strangerMs`. Remplace la liste
   * précédente. `Mesh` s'en charge quand le carnet est rangé (`seenStorage`).
   */
  setKnownUsers(userIds: Iterable<string>): void {
    this.knownUsers = new Set(userIds);
  }

  /**
   * Oublie ce que `rate.for` a rendu pour `userId`, ou pour tous : à appeler quand la liste de
   * l'application change. La surcharge est recalculée à la prochaine rencontre ; les voisins
   * directs concernés reçoivent aussitôt leur nouvelle trame `limits`. Un nœud lointain qui m'a
   * demandé mes limites (`plexus:limits`) garde sa réponse jusqu'à son expiration (5 min).
   */
  refreshRates(userId?: string): void {
    if (!this.limiter) return;
    for (const nodeId of this.limiter.refresh(userId)) this.sendLimits(nodeId);
  }

  get isJoined(): boolean {
    return this.joined;
  }

  /** Publie le nœud dans le lobby et commence à se connecter aux autres. */
  async join(): Promise<void> {
    if (this.joined) return;
    if (!(await this.userVerifier.verify(this.currentUser, this.nodeId))) {
      throw new PlexusIdentityError("Invalid user certificate or profile for this node");
    }
    await this.announce();
    this.joined = true;
    this.scheduler.start();
  }

  /** Retire le nœud du lobby et ferme toutes les connexions. */
  async leave(): Promise<void> {
    if (!this.joined) return;
    this.joined = false;
    this.scheduler.stop();
    for (const session of this.sessions.all()) this.endSession(session, "left");
    for (const peer of [...this.peers.values()]) peer.link.close();
    this.replies.clear(new PlexusStateError("Node left before the request completed"));
    this.pacer?.clear(new PlexusStateError("Node left before the message could be sent"));
    for (const message of this.pending.clear()) {
      message.reject(new PlexusStateError("Node left before the message could be routed"));
    }
    clearTimeout(this.flushTimer);
    this.flushTimer = undefined;
    this.dirtyRoutes.clear();
    this.lostRoutes.clear();
    this.router.clear();
    this.publishState();
    try {
      await this.lobby?.withdraw(this.nodeId);
    } catch (error) {
      this.error$.next({ context: "withdraw", error });
    }
  }

  /**
   * Envoie un message à un nœud, directement ou par relais. Se résout quand le message a quitté
   * le nœud ; sans route au bout de `pendingTtlMs`, se rejette en `PlexusNoRouteError`.
   * `avoid` : nœuds à ne pas traverser (32 au plus), signés avec le message et vérifiés à l'arrivée.
   */
  async send(options: {
    to: string;
    type: string;
    body?: unknown;
    avoid?: string[];
    dedupId?: string;
  }): Promise<void> {
    this.assertJoined();
    await this.pace(options.to, options.type);
    await this.emit(
      { to: options.to, type: options.type, ...dedup(options.dedupId) },
      options.body,
      options.avoid,
    );
  }

  /**
   * Diffuse un message à tout le maillage : chaque nœud le relaie à ses voisins, une seule
   * livraison par nœud. Retourne le nombre de pairs directs atteints.
   */
  async broadcast(options: {
    type: string;
    body?: unknown;
    avoid?: string[];
    dedupId?: string;
  }): Promise<number> {
    this.assertJoined();
    await this.paceBroadcast();
    // Pas de destinataire unique : un broadcast part en clair, lisible par tout le maillage.
    const envelope = await this.sign(
      { from: this.nodeId, to: BROADCAST, type: options.type, ...dedup(options.dedupId) },
      {
        body: options.body,
        avoid: options.avoid,
      },
    );
    let reached = 0;
    for (const nodeId of [...this.peers.keys()]) {
      if (envelope.avoid?.includes(nodeId)) continue;
      try {
        this.sendTo(nodeId, envelope);
        reached++;
      } catch (error) {
        this.error$.next({ context: "broadcast", error });
      }
    }
    return reached;
  }

  /**
   * Envoie une requête et attend la réponse du nœud (`onRequest` côté distant). La réponse
   * reprend la liste `avoid` de la requête.
   */
  async request<T = unknown>(options: {
    to: string;
    type: string;
    body?: unknown;
    timeout?: number;
    avoid?: string[];
    /** Copies d'une même requête (voir `send`) : le handler distant ne la traite qu'une fois. */
    dedupId?: string;
  }): Promise<T> {
    this.assertJoined();
    // L'attente dans la file compte dans le délai de la requête.
    return this.ask<T>(options, this.pace(options.to, options.type));
  }

  /** Une requête qui part quand `ready` se résout (aussitôt par défaut : hors file). */
  private ask<T>(
    options: Parameters<Plexus["request"]>[0],
    ready: Promise<void> = Promise.resolve(),
  ): Promise<T> {
    const requestId = crypto.randomUUID();
    const timeoutMs = options.timeout ?? this.config.requestTimeoutMs;
    const stamps = { to: options.to, type: options.type, requestId, ...dedup(options.dedupId) };
    const reply = this.replies.create(requestId, {
      timeoutMs,
      timeout: () => new PlexusTimeoutError(requestId, timeoutMs),
    });
    this.pendingRequests.set(requestId, { to: options.to, sentAt: Date.now() });
    const forget = () => this.pendingRequests.delete(requestId);
    reply.then(forget, forget);
    ready
      .then(() => {
        // Expirée pendant l'attente : rien à envoyer.
        if (this.replies.has(requestId)) return this.emit(stamps, options.body, options.avoid);
      })
      .catch((error) => this.replies.reject(requestId, error));
    return reply as Promise<T>;
  }

  // --- Lobby ---

  private freeSlots(): number {
    return Math.max(0, this.config.maxDirect - this.peers.size - this.sessions.bound.size);
  }

  private async announce(): Promise<void> {
    if (!this.lobby) return;
    const entry = {
      nodeId: this.nodeId,
      instanceId: this.instanceId,
      user: this.currentUser,
      freeSlots: this.freeSlots(),
      publishedAt: Date.now(),
    };
    await this.lobby.announce({
      ...entry,
      publicKey: this.identity.publicKey,
      signature: await this.identity.sign(presenceBytes(entry)),
    });
  }

  /** Une présence n'est retenue que si elle est signée par la clé dont son `nodeId` est l'empreinte. */
  private async isAuthentic(entry: PresenceEntry): Promise<boolean> {
    if (this.verifiedPresence.get(entry.nodeId) === entry.signature) return true;
    const valid =
      (await PlexusIdentity.nodeIdOf(entry.publicKey).catch(() => null)) === entry.nodeId &&
      (await this.userVerifier.verify(entry.user, entry.nodeId)) &&
      (await PlexusIdentity.verify(entry.publicKey, presenceBytes(entry), entry.signature));
    if (valid) {
      this.verifiedPresence.set(
        entry.nodeId,
        entry.signature,
        Date.now() + PRESENCE_MEMORY_ANNOUNCES * this.config.announceIntervalMs,
      );
    }
    return valid;
  }

  /** Propose une connexion aux candidats. Seul le plus petit `nodeId` d'une paire initie. */
  private async discover(): Promise<void> {
    if (!this.joined) return;
    // Un nœud connu des deux est contacté par le maillage : sans serveur, et chiffré.
    const candidates = new Map<string, Candidate>();
    for (const candidate of await this.lobbyCandidates()) {
      candidates.set(candidate.nodeId, candidate);
    }
    for (const candidate of this.routeCandidates()) {
      const known = candidates.get(candidate.nodeId);
      candidates.set(candidate.nodeId, known ? { ...known, ...candidate } : candidate);
    }
    await this.offerTo(candidates.values());
  }

  private async offerTo(candidates: Iterable<Candidate>): Promise<void> {
    for (const candidate of candidates) {
      if (this.freeSlots() === 0) return;
      await this.consider(candidate);
    }
  }

  /**
   * Les nœuds joints par relais, à qui proposer un lien par le maillage. Leur annonce de route,
   * vérifiée à son arrivée, porte leur clé et leur utilisateur.
   */
  private routeCandidates(): Candidate[] {
    const carrier = this.meshCarrier;
    if (!carrier) return [];
    const candidates: Candidate[] = [];
    for (const [nodeId, route] of this.router.all()) {
      if (route.distance <= 1 || nodeId === this.nodeId) continue;
      const { advert } = route;
      candidates.push({
        nodeId,
        publicKey: advert.publicKey,
        user: advert.user,
        ...(advert.freeSlots !== undefined && { freeSlots: advert.freeSlots }),
        carrier,
      });
    }
    return candidates;
  }

  /**
   * Un nœud qui n'a qu'un voisin direct en dépend tout entier : il propose aussitôt des liens aux
   * nœuds qu'il découvre par lui, sans attendre le prochain `discover`.
   */
  private reachOut(): void {
    if (!this.joined || this.peers.size !== 1 || this.reachingOut) return;
    this.reachingOut = true;
    this.offerTo(this.routeCandidates())
      .catch((error) => this.error$.next({ context: "discover", error }))
      .finally(() => {
        this.reachingOut = false;
      });
  }

  /**
   * Les présences vérifiées du lobby. Au passage, un pair qui a redémarré perd son ancien lien,
   * mort même s'il paraît ouvert.
   */
  private async lobbyCandidates(): Promise<Candidate[]> {
    if (!this.lobby || !this.lobbyCarrier) return [];
    const carrier = this.lobbyCarrier;
    const entries: unknown[] = await this.lobby.list();
    const candidates: Candidate[] = [];
    for (const raw of entries) {
      // Le lobby n'est pas de confiance : une entrée mal formée est ignorée.
      const parsed = PresenceEntrySchema.safeParse(raw);
      if (!parsed.success) continue;
      const entry = parsed.data;
      if (entry.nodeId === this.nodeId || !(await this.isAuthentic(entry))) continue;
      const peer = this.peers.get(entry.nodeId);
      if (peer && peer.instanceId !== entry.instanceId) peer.link.close();
      candidates.push({
        nodeId: entry.nodeId,
        instanceId: entry.instanceId,
        publicKey: entry.publicKey,
        user: entry.user,
        freeSlots: entry.freeSlots,
        carrier,
      });
    }
    return candidates;
  }

  /** Propose un lien au candidat, si les règles le permettent et que l'application l'accepte. */
  private async consider(candidate: Candidate): Promise<void> {
    const id = candidate.nodeId;
    const busy = () => this.peers.has(id) || this.sessions.forNode(id) !== undefined;
    if (busy() || !(this.nodeId < id) || (candidate.freeSlots ?? 1) <= 0) return;
    if (this.retryAfter.has(id) || this.banned.has(id)) return;
    if (!(await this.accepts(candidateOf(id, candidate.publicKey, candidate.user)))) return;
    // L'application a pu répondre de façon asynchrone : l'état a pu changer entre-temps.
    if (busy() || this.freeSlots() === 0) return;
    void this.initiate(candidate);
  }

  private async initiate(candidate: Candidate): Promise<void> {
    const now = Date.now();
    const { nodeId, instanceId, publicKey, user, carrier } = candidate;
    const session: Session = {
      sessionId: crypto.randomUUID(),
      role: "offer",
      remote: { nodeId, instanceId, publicKey, user },
      carrier,
      startedAt: now,
      deadline: now + this.config.connectTimeoutMs,
    };
    this.startSession(session);
    try {
      const offer = await this.transport.createOffer(nodeId);
      if (!this.sessions.has(session)) {
        offer.cancel();
        return;
      }
      session.offer = offer;
      await carrier.send(await this.signalTo(nodeId, session.sessionId, "offer", offer.sdp));
    } catch (error) {
      this.failSession(session, error);
    }
  }

  /** Traite les signaux d'un porteur un à un, dans leur ordre d'arrivée. */
  private listen(carrier: SignalCarrier): void {
    let queue = Promise.resolve();
    carrier.incoming.subscribe((raw) => {
      queue = queue
        .then(() => this.receiveSignal(raw, carrier))
        .catch((error) => this.error$.next({ context: "signal", error }));
    });
  }

  private async pollSignals(): Promise<void> {
    if (!this.joined) return;
    await this.lobbyCarrier?.poll();
  }

  /**
   * Un signal porté par le maillage : jamais remis à l'application. Son émetteur doit être celui
   * du message qui le porte, et ne pas en envoyer plus de `MAX_SIGNALS_PER_NODE` par fenêtre.
   */
  private receiveMeshSignal(from: string, body: unknown): void {
    if (!this.meshCarrier || (body as { from?: unknown } | null)?.from !== from) return;
    const recent = this.signalCounts.get(from);
    if (!recent) this.signalCounts.set(from, { count: 1 }, Date.now() + SIGNAL_WINDOW_MS);
    else if (++recent.count > MAX_SIGNALS_PER_NODE) return;
    this.meshCarrier.receive(body);
  }

  /** Un signal arrivé par `carrier` : validé, authentifié, puis traité selon son type. */
  private async receiveSignal(raw: unknown, carrier: SignalCarrier): Promise<void> {
    let message: SignalMessage | undefined;
    try {
      message = await this.checkSignal(raw);
    } catch (error) {
      this.error$.next({ context: "signal", error });
      return;
    }
    if (!message) return;
    if (message.kind === "offer") void this.answerOffer(message, carrier);
    else if (message.kind === "answer") void this.handleAnswer(message);
    else this.handleReject(message);
  }

  /**
   * Valide et authentifie un signal du lobby ou du maillage. Lève une erreur s'il est mal formé ou
   * non authentique ; rend `undefined` s'il ne concerne pas ce nœud.
   */
  private async checkSignal(raw: unknown): Promise<SignalMessage | undefined> {
    const parsed = SignalMessageSchema.safeParse(raw);
    if (!parsed.success) throw new MalformedSignal(z.prettifyError(parsed.error));
    const message = parsed.data;
    if (message.from === this.nodeId || message.to !== this.nodeId) return undefined;
    if (
      !(await isAuthenticSignal(message)) ||
      !(await this.userVerifier.verify(message.fromUser, message.from))
    ) {
      throw new Error(`Rejected unauthenticated signal claiming to come from ${message.from}`);
    }
    return message;
  }

  /** Une offre du lobby ou du maillage : la réponse, ou le refus, repart par le même porteur. */
  private answerOffer(message: SignalMessage, carrier: SignalCarrier): Promise<void> {
    const { from, sessionId } = message;
    return this.handleOffer(message, {
      carrier,
      deadline: Date.now() + this.config.connectTimeoutMs,
      answer: async (sdp) => carrier.send(await this.signalTo(from, sessionId, "answer", sdp)),
      reject: async () => carrier.send(await this.signalTo(from, sessionId, "reject")),
    });
  }

  private async handleOffer(message: IncomingOffer, reply: OfferReply): Promise<void> {
    const { from, sessionId } = message;
    if (!message.sdp) return;
    const candidate = candidateOf(from, message.publicKey, message.fromUser);
    if (this.banned.has(from) || !(await this.accepts(candidate))) {
      await reply.reject();
      return;
    }
    // Un pair qui revient (onglet rechargé, même nodeId) remplace l'ancien lien, peut-être mort.
    this.peers.get(from)?.link.close();
    const previous = this.sessions.forNode(from);
    if (previous) this.endSession(previous, "superseded");
    if (this.freeSlots() === 0) {
      await reply.reject();
      return;
    }
    const session: Session = {
      sessionId,
      role: "answer",
      remote: remoteOf(message),
      carrier: reply.carrier,
      startedAt: Date.now(),
      deadline: reply.deadline,
    };
    this.startSession(session);
    try {
      const answer = await this.transport.acceptOffer(from, message.sdp);
      if (!this.sessions.has(session)) {
        answer.cancel();
        return;
      }
      session.answer = answer;
      await reply.answer(answer.sdp);
      this.openLink(session, await answer.link);
    } catch (error) {
      this.failSession(session, error);
    }
  }

  private async handleAnswer(message: SignalMessage): Promise<void> {
    const session = this.sessions.offer(message.sessionId);
    if (!session?.offer || session.remote?.nodeId !== message.from || !message.sdp) return;
    const { remote, offer } = session;
    // Une autre instance du nœud a pu relever l'offre (redémarrage, inscription d'un appareil),
    // sous un autre utilisateur que celui de sa présence : l'application en décide à nouveau.
    if (message.fromUser.certificate.userId !== remote.user.certificate.userId) {
      const candidate = candidateOf(message.from, message.publicKey, message.fromUser);
      if (!(await this.accepts(candidate))) {
        this.failSession(session, new Error("rejected"));
        return;
      }
      if (!this.sessions.has(session)) return;
    }
    // Signée par le pair : elle fait foi, même si sa présence disait autre chose.
    remote.instanceId = message.fromInstanceId;
    remote.user = message.fromUser;
    try {
      this.openLink(session, await offer.complete(message.sdp, message.from));
    } catch (error) {
      this.failSession(session, error);
    }
  }

  private handleReject(message: SignalMessage): void {
    const session = this.sessions.offer(message.sessionId);
    if (!session || session.remote?.nodeId !== message.from) return;
    this.failSession(session, new Error("rejected"));
  }

  private async accepts(peer: PeerCandidate): Promise<boolean> {
    if (!this.acceptPeer) return true;
    try {
      return (await this.acceptPeer(peer)) === true;
    } catch (error) {
      this.error$.next({ context: "acceptPeer", error });
      return false;
    }
  }

  private async signalTo(
    to: string,
    sessionId: string,
    kind: SignalMessage["kind"],
    sdp?: string,
  ): Promise<SignalMessage> {
    const unsigned: UnsignedSignal = {
      from: this.nodeId,
      fromInstanceId: this.instanceId,
      fromUser: this.currentUser,
      to,
      sessionId,
      kind,
      ...(sdp !== undefined && { sdp }),
      sentAt: Date.now(),
    };
    return {
      ...unsigned,
      publicKey: this.identity.publicKey,
      signature: await this.identity.sign(signalBytes(unsigned)),
    };
  }

  // --- Signaux portés par l'application ---

  /**
   * Une offre à remettre par l'application (lien, QR code, tag NFC…), valable pour le premier nœud
   * qui y répond par `acceptSignal`. Sa réponse revient par le même chemin : `acceptSignal` sur ce
   * nœud ouvre alors le lien. Tant que personne n'y a répondu, l'offre n'occupe pas d'emplacement.
   */
  async createOffer(options: CreateOfferOptions = {}): Promise<CreatedOffer> {
    this.assertJoined();
    const { ttlMs = DEFAULT_OFFER_TTL_MS, format = "signed", label } = options;
    if (!(ttlMs > 0 && ttlMs <= MAX_OFFER_TTL_MS)) {
      throw new RangeError(`ttlMs must be in ]0, ${MAX_OFFER_TTL_MS}]`);
    }
    if (format !== "signed" && format !== "minimal") {
      throw new TypeError(`Unknown signal format "${String(format)}"`);
    }
    if (label !== undefined && format !== "minimal") {
      throw new TypeError(
        "label only applies to a minimal offer: a signed one carries the profile",
      );
    }
    this.assertRoomForSignal("offer");
    const now = Date.now();
    const expiresAt = Math.ceil(now + ttlMs);
    const session: Session = {
      sessionId: crypto.randomUUID(),
      role: "offer",
      carrier: new AppCarrier(),
      startedAt: now,
      deadline: expiresAt,
      ...(format === "minimal" && { minimal: {} }),
    };
    this.startSession(session);
    try {
      const offer = await this.transport.createOffer();
      if (!this.sessions.has(session)) {
        offer.cancel();
        throw new PlexusStateError("Offer cancelled before it was created");
      }
      session.offer = offer;
      const { sessionId, minimal } = session;
      if (!minimal) {
        const signal = await this.signInvitation("offer", sessionId, offer.sdp, expiresAt);
        return { sessionId, signal, expiresAt };
      }
      const signal = encodeMinimalOffer(offer.sdp, label);
      minimal.offer = signal;
      minimal.tag = await offerTag(signal);
      return { sessionId, signal, expiresAt };
    } catch (error) {
      this.failSession(session, error);
      throw error;
    }
  }

  /**
   * Un signal remis par l'application. Une offre (`createOffer` d'un autre nœud) : rend la réponse
   * à lui remettre, si `acceptPeer` l'accepte. Une réponse à une offre de ce nœud : ouvre le lien.
   * Lève une erreur pour un signal invalide, expiré, inattendu ou refusé.
   *
   * Pour une invitation minimale, `acceptPeer` n'est appelé qu'une fois le lien ouvert et le pair
   * reconnu, avant tout autre échange.
   */
  async acceptSignal(
    signal: Uint8Array,
    options: AcceptSignalOptions = {},
  ): Promise<AcceptedSignal> {
    this.assertJoined();
    const invitation = await decodeInvitation(signal);
    if (invitation.format === "minimal") {
      if (invitation.kind === "answer") return this.completeMinimalOffer(signal, invitation);
      if (options.allowMinimal !== true) {
        throw new PlexusStateError("Minimal offer: accept it with { allowMinimal: true }");
      }
      return this.answerMinimalOffer(signal, invitation);
    }
    if (invitation.from === this.nodeId) throw notForThisNode();
    await verifySigned(invitation, this.nodeId, this.userVerifier);
    assertFresh(invitation);
    return invitation.kind === "offer"
      ? this.answerAppOffer(invitation)
      : this.completeAppOffer(invitation);
  }

  /** Abandonne une offre de `createOffer`. Faux si elle n'est plus en cours. */
  cancelOffer(sessionId: string): boolean {
    const session = this.sessions.offer(sessionId);
    if (session?.carrier.name !== "app") return false;
    this.endSession(session, "cancelled");
    return true;
  }

  private assertRoomForSignal(role: Session["role"]): void {
    const waiting = this.sessions
      .all()
      .filter(
        (session) => session.carrier.name === "app" && session.role === role && !session.remote,
      ).length;
    if (waiting >= MAX_APP_OFFERS) {
      throw new PlexusStateError(`At most ${MAX_APP_OFFERS} ${role}s may wait for their peer`);
    }
  }

  private signInvitation(
    kind: "offer" | "answer",
    sessionId: string,
    sdp: string,
    expiresAt: number,
    to?: string,
  ): Promise<Uint8Array> {
    return encodeSigned(
      {
        kind,
        sessionId,
        instanceId: this.instanceId,
        user: this.currentUser,
        expiresAt,
        sdp,
        ...(to !== undefined && { to }),
      },
      this.identity,
    );
  }

  private async answerAppOffer(offer: SignedSignal): Promise<AcceptedSignal> {
    const { from, sessionId } = offer;
    const carrier = new AppCarrier();
    // La réponse fait le chemin inverse de l'offre : elle a le même délai.
    const deadline = Math.max(Date.now() + this.config.connectTimeoutMs, offer.expiresAt);
    void this.handleOffer(offer, {
      carrier,
      deadline,
      answer: async (sdp) =>
        carrier.answer(await this.signInvitation("answer", sessionId, sdp, deadline, from)),
      reject: async () => carrier.close("Offer refused"),
    }).finally(() => carrier.close("Offer not answered"));
    const signal = await carrier.reply;
    return {
      kind: "answer",
      sessionId,
      from: candidateOf(from, offer.publicKey, offer.fromUser),
      signal,
    };
  }

  private async completeAppOffer(message: SignedSignal): Promise<AcceptedSignal> {
    const { sessionId } = message;
    const session = this.sessions.offer(sessionId);
    // Une réponse signée à une offre minimale n'est pas celle qu'elle attend.
    if (!session?.offer || session.carrier.name !== "app" || session.minimal) {
      throw new PlexusStateError("No pending offer for this answer");
    }
    if (session.remote) throw new PlexusStateError("Offer already answered");
    await this.admitPeer(session, remoteOf(message));
    session.deadline = Date.now() + this.config.connectTimeoutMs;
    try {
      this.openAppLink(session, await session.offer.complete(message.sdp, message.from));
    } catch (error) {
      this.failSession(session, error);
      throw error;
    }
    return { kind: "connected", sessionId, nodeId: message.from };
  }

  /**
   * Accepte le pair d'une session de l'application et l'y rattache, ou lève une erreur. Celui qui
   * répond remplace un ancien lien avec ce pair, peut-être mort ; celui qui offre le garde.
   */
  private async admitPeer(session: Session, remote: Remote): Promise<void> {
    const { nodeId, publicKey, user } = remote;
    if (nodeId === this.nodeId) throw notForThisNode();
    if (this.banned.has(nodeId) || !(await this.accepts(candidateOf(nodeId, publicKey, user)))) {
      throw new PlexusStateError(`Peer ${nodeId} refused`);
    }
    // L'application a pu répondre de façon asynchrone : l'état a pu changer entre-temps.
    if (!this.sessions.has(session) || session.remote) {
      throw new PlexusStateError("No pending offer for this answer");
    }
    const previous = this.sessions.forNode(nodeId);
    if (session.role === "answer") {
      this.peers.get(nodeId)?.link.close();
      if (previous) this.endSession(previous, "superseded");
    } else if (this.peers.has(nodeId) || previous) {
      throw new PlexusStateError(`Already connected or connecting to ${nodeId}`);
    }
    if (this.freeSlots() === 0) throw new PlexusStateError("No free direct slot");
    this.sessions.bind(session, remote);
    this.peerConnecting$.next({ nodeId });
    this.publishState();
  }

  private openAppLink(session: Session, link: PeerLink): void {
    this.openLink(session, link);
    const nodeId = session.remote?.nodeId;
    if (nodeId === undefined || this.peers.get(nodeId)?.link !== link) {
      throw new Error("Link refused");
    }
  }

  // --- Invitations minimales : le lien d'abord, l'identité ensuite ---

  private async answerMinimalOffer(
    signal: Uint8Array,
    offer: MinimalOffer,
  ): Promise<AcceptedSignal> {
    const tag = await offerTag(signal);
    if (
      this.sessions
        .all()
        .some((session) => session.role === "offer" && session.minimal?.tag === tag)
    ) {
      throw notForThisNode();
    }
    if (this.freeSlots() === 0) throw new PlexusStateError("No free direct slot");
    this.assertRoomForSignal("answer");
    const now = Date.now();
    const session: Session = {
      sessionId: crypto.randomUUID(),
      role: "answer",
      carrier: new AppCarrier(),
      startedAt: now,
      // L'offre ne dit pas quand elle expire : son auteur la ferme de son côté.
      deadline: now + DEFAULT_OFFER_TTL_MS,
      minimal: { offer: signal, tag },
    };
    this.startSession(session);
    try {
      const pending = await this.transport.acceptOffer(undefined, offer.sdp);
      if (!this.sessions.has(session)) {
        pending.cancel();
        throw new PlexusStateError("Offer not answered");
      }
      session.answer = pending;
      const answer = await encodeMinimalAnswer(signal, pending.sdp);
      // Le lien s'ouvrira quand l'auteur de l'offre aura reçu la réponse.
      pending.link
        .then((link) => this.identifyLink(session, link, { offer: signal, answer }))
        .catch((error) => this.failSession(session, error));
      return {
        kind: "answer",
        sessionId: session.sessionId,
        ...(offer.label !== undefined && { label: offer.label }),
        signal: answer,
      };
    } catch (error) {
      this.failSession(session, error);
      throw error;
    }
  }

  private async completeMinimalOffer(
    signal: Uint8Array,
    answer: MinimalAnswer,
  ): Promise<AcceptedSignal> {
    const session = this.sessions
      .all()
      .find(({ role, minimal }) => role === "offer" && minimal?.tag === answer.tag);
    const offer = session?.minimal?.offer;
    if (!session?.offer || !session.minimal || !offer) {
      throw new PlexusStateError("No pending offer for this answer");
    }
    if (session.minimal.answered) throw new PlexusStateError("Offer already answered");
    if (this.freeSlots() === 0) throw new PlexusStateError("No free direct slot");
    session.minimal.answered = true;
    session.deadline = Date.now() + this.config.connectTimeoutMs;
    try {
      const link = await session.offer.complete(answer.sdp);
      const nodeId = await this.identifyLink(session, link, { offer, answer: signal });
      return { kind: "connected", sessionId: session.sessionId, nodeId };
    } catch (error) {
      this.failSession(session, error);
      throw error;
    }
  }

  /**
   * Présentations sur un lien ouvert par une invitation minimale. Le lien n'entre dans le maillage
   * que si chacun a reconnu et accepté l'autre ; sinon il est fermé. Rend le `nodeId` du pair.
   */
  private async identifyLink(
    session: Session,
    link: PeerLink,
    transcript: Transcript,
  ): Promise<string> {
    // Avant toute attente : les trames du pair peuvent déjà arriver.
    const frames = new LinkFrames(link);
    try {
      if (!this.joined || !this.sessions.has(session)) {
        link.close();
        throw new PlexusStateError("Session ended before the link opened");
      }
      session.link = link;
      session.deadline = Date.now() + this.config.connectTimeoutMs;
      const { role } = session;
      const theirRole: LinkRole = role === "offer" ? "answer" : "offer";
      frames.send(
        await present(this.identity, this.instanceId, this.currentUser, role, transcript),
      );
      const remote = await recognize(await frames.next(), theirRole, transcript, this.userVerifier);
      await this.admitPeer(session, remote);
      frames.send(READY);
      assertReady(await frames.next());
      // Le pair n'envoie rien d'autre avant d'avoir reçu mon accord ; la suite est au maillage.
      frames.stop();
      session.link = undefined;
      this.openAppLink(session, link);
      return remote.nodeId;
    } finally {
      frames.stop();
    }
  }

  // --- Cycle de vie des connexions ---

  private startSession(session: Session): void {
    this.sessions.add(session);
    if (!session.remote) return;
    this.peerConnecting$.next({ nodeId: session.remote.nodeId });
    this.publishState();
  }

  /**
   * Abandonne les connexions qui ne se sont pas ouvertes à temps, les routes dont la destination
   * ne s'annonce plus et les messages restés trop longtemps sans route.
   */
  private sweep(): void {
    const now = Date.now();
    for (const session of this.sessions.all()) {
      if (session.deadline < now) {
        this.failSession(
          session,
          new Error(isOpenOffer(session) ? "offer expired" : "connection timed out"),
        );
      }
    }
    this.routesLost(this.router.expire(3 * this.config.routeAdvertIntervalMs));
    for (const message of this.pending.expire(this.config.pendingTtlMs)) {
      this.dropOutgoing(message.item, "noRoute");
      message.reject(new PlexusNoRouteError(message.item.stamps.to));
    }
  }

  /** La session a échoué : son pair n'est pas relancé avant `retryDelayMs`. */
  private failSession(session: Session, error: unknown): void {
    if (!this.sessions.has(session)) return;
    const nodeId = session.remote?.nodeId;
    if (nodeId !== undefined) {
      this.retryAfter.set(nodeId, true, Date.now() + this.config.retryDelayMs);
    }
    this.endSession(session, error instanceof Error ? error.message : String(error));
  }

  private endSession(session: Session, reason: string): void {
    if (!this.sessions.delete(session)) return;
    session.offer?.cancel();
    session.answer?.cancel();
    session.link?.close();
    if (session.carrier instanceof AppCarrier) session.carrier.close(reason);
    if (session.carrier.name === "app") {
      this.sessionSettled$.next({
        sessionId: session.sessionId,
        ...(session.remote && { nodeId: session.remote.nodeId }),
        reason,
      });
    }
    if (!session.remote) return;
    this.peerLost$.next({ nodeId: session.remote.nodeId, reason });
    this.publishState();
  }

  private openLink(session: Session, link: PeerLink): void {
    const pending = session.remote;
    if (
      !this.joined ||
      !pending ||
      !this.sessions.has(session) ||
      this.banned.has(pending.nodeId)
    ) {
      link.close();
      return;
    }
    const { nodeId } = pending;
    this.sessions.delete(session);
    this.retryAfter.delete(nodeId);
    // Traitement en série par lien : la vérification des signatures est asynchrone, l'ordre
    // d'arrivée doit pourtant être respecté.
    let inbox = Promise.resolve();
    // Avant la première trame : la limite de ce lien peut être surchargée (`rate.for`).
    this.limiter?.meetLink(nodeId, pending.user.certificate.userId);
    const messages = link.onMessage.subscribe((data) => {
      // Avant de décoder et de vérifier : un flood ne coûte presque rien à écarter.
      if (this.limiter && !this.limiter.admitFrame(nodeId, data.length)) {
        this.reportLinkLimit(nodeId);
        return;
      }
      inbox = inbox
        .then(() => this.receive(nodeId, data))
        .catch((error) => this.error$.next({ context: `receive from ${nodeId}`, error }));
    });
    const closes = link.onClose.subscribe(() => this.closeLink(nodeId, link));
    const strangerMs = this.limiter?.limits.strangerMs;
    // Sans `unref`, un lien ouvert garderait le processus en vie pour une simple publication.
    const trustTimer =
      strangerMs === undefined
        ? undefined
        : setTimeout(() => {
            if (this.peers.get(nodeId)?.link === link) this.publishState();
          }, strangerMs);
    (trustTimer as { unref?: () => void } | undefined)?.unref?.();
    this.peers.set(nodeId, {
      link,
      instanceId: pending.instanceId ?? "",
      publicKey: pending.publicKey,
      user: pending.user,
      lastSeen: Date.now(),
      since: Date.now(),
      trustTimer,
      unsubscribe: () => {
        messages.unsubscribe();
        closes.unsubscribe();
      },
    });
    this.peerConnected$.next({ nodeId, userId: pending.user.certificate.userId });
    if (session.carrier.name === "app") {
      this.sessionSettled$.next({ sessionId: session.sessionId, nodeId });
    }
    this.publishState();
    void this.flushPending(nodeId);
    void this.greet(nodeId).catch((error) => this.error$.next({ context: "routes", error }));
  }

  private closeLink(nodeId: string, link: PeerLink): void {
    const peer = this.peers.get(nodeId);
    if (peer?.link !== link) return;
    peer.unsubscribe();
    clearTimeout(peer.trustTimer);
    this.peers.delete(nodeId);
    this.limiter?.forgetLink(nodeId);
    this.linkReports.delete(nodeId);
    this.linkStrikes.delete(nodeId);
    this.slowDowns.delete(nodeId);
    this.peerLost$.next({ nodeId, reason: "link closed" });
    this.routesLost(this.router.removeVia(nodeId));
    this.publishState();
  }

  /**
   * Utilisateur d'un nœud : celui du lien direct ou de l'annonce de route, le profil le plus
   * récent l'emportant. Tous ont été vérifiés à leur arrivée.
   */
  private userOf(nodeId: string): PlexusUser | undefined {
    const candidates = [
      this.sessions.forNode(nodeId)?.remote.user,
      this.peers.get(nodeId)?.user,
      this.router.get(nodeId)?.advert.user,
    ].filter((user): user is PlexusUser => user !== undefined);
    return candidates.reduce<PlexusUser | undefined>(
      (best, user) => (!best || user.profile.issuedAt > best.profile.issuedAt ? user : best),
      undefined,
    );
  }

  /**
   * Profil le plus récent de chaque utilisateur connu. Le profil appartient à l'utilisateur, pas
   * au nœud : tous ses nœuds affichent le plus récent, quel que soit celui qui l'a propagé.
   */
  private latestProfiles(): Map<string, UserProfile> {
    const profiles = new Map<string, UserProfile>();
    const consider = (user: PlexusUser | undefined) => {
      if (!user) return;
      const known = profiles.get(user.certificate.userId);
      if (!known || user.profile.issuedAt > known.issuedAt) {
        profiles.set(user.certificate.userId, user.profile);
      }
    };
    consider(this.currentUser);
    for (const session of this.sessions.bound.values()) consider(session.remote.user);
    for (const peer of this.peers.values()) consider(peer.user);
    for (const route of this.router.all().values()) consider(route.advert.user);
    return profiles;
  }

  /**
   * Un autre nœud du même utilisateur a publié un profil plus récent : signé par la clé de
   * l'utilisateur, il vaut aussi pour ce nœud, qui le reprend et le propage.
   */
  private adoptProfile(profile: UserProfile | undefined): void {
    if (!profile || profile.issuedAt <= this.currentUser.profile.issuedAt) return;
    this.setUser({ certificate: this.currentUser.certificate, profile });
    if (!this.joined) return;
    Promise.all([this.announce(), this.advertise()]).catch((error) =>
      this.error$.next({ context: "profile", error }),
    );
  }

  private setUser(user: PlexusUser): void {
    this.currentUser = user;
    try {
      this.onUserChange?.(user);
    } catch (error) {
      this.error$.next({ context: "profile", error });
    }
  }

  private publishState(): void {
    const profiles = this.latestProfiles();
    this.adoptProfile(profiles.get(this.userId));
    const nodes: Record<string, NodeEntry> = {};
    const entry = (
      nodeId: string,
      publicKey: PublicKeyJwk,
      fields: Pick<NodeEntry, "distance" | "state" | "lastSeen" | "via">,
    ): NodeEntry => {
      const { userId } = (this.userOf(nodeId) as PlexusUser).certificate;
      return {
        nodeId,
        userId,
        metadata: (profiles.get(userId) as UserProfile).metadata,
        publicKey,
        ...fields,
      };
    };
    for (const [nodeId, session] of this.sessions.bound) {
      nodes[nodeId] = entry(nodeId, session.remote.publicKey, {
        distance: 1,
        state: "connecting",
        lastSeen: session.startedAt,
      });
    }
    for (const [nodeId, peer] of this.peers) {
      nodes[nodeId] = entry(nodeId, peer.publicKey, {
        distance: 1,
        state: "connected",
        lastSeen: peer.lastSeen,
      });
    }
    for (const [nodeId, route] of this.router.all()) {
      if (nodes[nodeId]) continue;
      nodes[nodeId] = entry(nodeId, route.advert.publicKey, {
        distance: route.distance,
        state: "routed",
        via: route.nextHop,
        lastSeen: route.updatedAt,
      });
    }
    this.nodes$.next(nodes);
    this.users$.next(this.groupUsers(nodes, profiles));
    this.capacity$.next({ maxDirect: this.config.maxDirect, freeSlots: this.freeSlots() });
  }

  private groupUsers(
    nodes: Record<string, NodeEntry>,
    profiles: Map<string, UserProfile>,
  ): Record<string, UserEntry> {
    const users: Record<string, UserEntry> = {};
    for (const nodeId of Object.keys(nodes).sort()) {
      const { userId, metadata } = nodes[nodeId];
      const known = users[userId];
      if (known) {
        known.nodeIds.push(nodeId);
        continue;
      }
      const { userPublicKey } = (this.userOf(nodeId) as PlexusUser).certificate;
      const profile = profiles.get(userId) as UserProfile;
      users[userId] = { userId, publicKey: userPublicKey, metadata, profile, nodeIds: [nodeId] };
    }
    for (const user of Object.values(users)) {
      if (this.trustEarned(user.userId)) user.trusted = true;
    }
    return users;
  }

  // --- Routage ---

  private nextAdvert(): Promise<RouteAdvert> {
    // Croissant même d'un redémarrage à l'autre : les voisins oublient vite l'ancienne instance.
    this.seq = Math.max(this.seq + 1, Date.now());
    const limits = this.limiter?.limits.perOrigin;
    const types = this.limiter?.announcedTypes() ?? {};
    return createAdvert(
      this.identity,
      this.currentUser,
      this.seq,
      limits && {
        perOrigin: {
          messages: limits.messages,
          ...(limits.burst !== undefined && { burst: limits.burst }),
          broadcasts: limits.broadcasts,
        },
        ...(Object.keys(types).length > 0 && { types }),
      },
      // Pour qui me propose un lien par le maillage : inutile s'il n'en reste aucun.
      this.meshCarrier ? this.freeSlots() : undefined,
    );
  }

  /** Renouvelle l'annonce du nœud et l'envoie à ses voisins, qui la propagent. */
  private async advertise(): Promise<void> {
    if (!this.joined) return;
    const advert = await this.nextAdvert();
    for (const nodeId of this.peers.keys()) {
      this.sendFrame(nodeId, { control: "routes", offers: [{ advert, distance: 0 }] });
    }
  }

  /** Nouveau voisin : annonce fraîche du nœud et table complète. */
  private async greet(nodeId: string): Promise<void> {
    // Un numéro neuf, pour qu'un voisin qui nous avait perdus nous reprenne aussitôt.
    const advert = await this.nextAdvert();
    if (!this.peers.has(nodeId)) return;
    // Avant les routes : le voisin règle son débit vers moi avant d'envoyer.
    this.sendLimits(nodeId);
    this.sendFrame(nodeId, {
      control: "routes",
      offers: [{ advert, distance: 0 }, ...this.router.exportFor(nodeId)],
    });
  }

  /**
   * Trame `limits` vers un voisin direct : les limites de ce lien et de son utilisateur, surcharge
   * comprise. Elle lui est propre ; sans surcharge, elle ne porte pas `origin`.
   */
  private sendLimits(nodeId: string): void {
    const peer = this.peers.get(nodeId);
    if (!this.limiter || !peer) return;
    const userId = peer.user.certificate.userId;
    const origin = this.limiter.limitsFor(userId, { nodeId, direct: true });
    this.sendFrame(nodeId, {
      control: "limits",
      perLink: this.limiter.meetLink(nodeId, userId),
      broadcasts: { messages: origin.perOrigin.broadcasts },
      ...(this.limiter.overridden(userId) && { origin }),
    });
  }

  private async receiveControl(from: string, frame: ControlFrame): Promise<void> {
    if (frame.control === "slowDown") {
      // Ce voisin me refuse : tout ce qui passe par lui attend, au lieu de se faire refuser.
      this.pacer?.hold(`link:${from}`, frame.retryAfter);
      return;
    }
    if (frame.control === "limits") {
      const peer = this.peers.get(from);
      if (peer) {
        peer.limits = {
          perLink: frame.perLink,
          broadcasts: frame.broadcasts,
          ...(frame.origin && { origin: frame.origin }),
        };
      }
      return;
    }
    if (frame.control === "withdraw") {
      this.routesLost(this.router.withdraw(from, frame.nodeIds));
      this.publishState();
      return;
    }
    const valid: RouteOffer[] = [];
    for (const offer of frame.offers) {
      if (await this.adverts.verify(offer.advert)) {
        valid.push(offer);
      } else {
        this.error$.next({
          context: `routes from ${from}`,
          error: new Error("Rejected a route advert with an invalid signature"),
        });
      }
    }
    // Le lien a pu se fermer pendant la vérification.
    if (!this.peers.has(from)) return;
    this.routesUpdated(this.router.apply(from, valid));
  }

  private routesUpdated(nodeIds: string[]): void {
    if (nodeIds.length === 0) return;
    for (const nodeId of nodeIds) {
      this.lostRoutes.delete(nodeId);
      this.dirtyRoutes.add(nodeId);
    }
    this.scheduleRouteFlush();
    this.publishState();
    for (const nodeId of nodeIds) void this.flushPending(nodeId);
    this.reachOut();
  }

  private routesLost(nodeIds: string[]): void {
    if (nodeIds.length === 0) return;
    for (const nodeId of nodeIds) {
      this.dirtyRoutes.delete(nodeId);
      this.lostRoutes.add(nodeId);
    }
    this.scheduleRouteFlush();
    this.publishState();
  }

  private scheduleRouteFlush(): void {
    if (this.flushTimer !== undefined || !this.joined) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = undefined;
      this.flushRoutes();
    }, ROUTE_FLUSH_DELAY_MS);
  }

  /** Envoie aux voisins les routes modifiées et les retraits depuis le dernier envoi. */
  private flushRoutes(): void {
    const dirty = new Set(this.dirtyRoutes);
    const lost = [...this.lostRoutes];
    this.dirtyRoutes.clear();
    this.lostRoutes.clear();
    for (const nodeId of this.peers.keys()) {
      const offers = this.router.exportFor(nodeId).filter((o) => dirty.has(o.advert.nodeId));
      if (offers.length > 0) this.sendFrame(nodeId, { control: "routes", offers });
      // Retrait empoisonné : une route qui passe désormais par ce voisin ne doit pas lui revenir.
      const withdrawn = [
        ...lost,
        ...[...dirty].filter((id) => this.router.get(id)?.nextHop === nodeId),
      ];
      if (withdrawn.length > 0) this.sendFrame(nodeId, { control: "withdraw", nodeIds: withdrawn });
    }
  }

  /** Pair direct par lequel joindre `nodeId`, s'il y en a un. */
  /**
   * Attend que les limites annoncées laissent partir un envoi vers `to` : celle de la destination
   * (son annonce de route signée, propre au type si elle en annonce une) et celle du lien vers le
   * prochain saut (sa trame `limits`).
   */
  private pace(to: string, type: string): Promise<void> {
    if (!this.pacer) return Promise.resolve();
    return this.pacer.acquire(`to:${to}`, () => {
      const wanted: { key: string; rate: Rate }[] = [];
      const limits = this.destinationLimits(to);
      const typed =
        limits?.types && Object.hasOwn(limits.types, type) ? limits.types[type] : undefined;
      if (typed) wanted.push({ key: `dest:${to}:type:${type}`, rate: typed });
      else if (limits) wanted.push({ key: `dest:${to}`, rate: limits.perOrigin });
      const hop = this.nextHopFor(to);
      const link = hop && this.peers.get(hop)?.limits?.perLink;
      if (hop && link) wanted.push({ key: `link:${hop}`, rate: link });
      return wanted;
    });
  }

  /**
   * Ce que `to` accepte de moi : sa trame `limits` s'il est voisin et me surcharge, sinon sa
   * réponse à `plexus:limits`, sinon son annonce de route publique.
   */
  private destinationLimits(to: string): AnnouncedLimits | undefined {
    const own = this.peers.get(to)?.limits?.origin ?? this.limitAnswers.get(to)?.limits;
    return own ?? this.router.get(to)?.advert.limits;
  }

  /**
   * La file vers une destination lointaine attend : elle me surcharge peut-être sans que son
   * annonce publique le dise. Une question par destination et par `LIMITS_ANSWER_MS`.
   */
  private paceWaiting(lane: string): void {
    if (!lane.startsWith("to:")) return;
    const to = lane.slice(3);
    if (this.peers.has(to) || this.askingLimits.has(to) || this.limitAnswers.has(to)) return;
    if (!this.router.get(to)?.advert.limits) return;
    this.askingLimits.add(to);
    this.ask<unknown>({ to, type: LIMITS_REQUEST, body: null })
      .then((answer) => {
        const parsed = AnnouncedLimitsSchema.safeParse(answer);
        const limits = parsed.success ? parsed.data : null;
        this.limitAnswers.set(to, { limits }, Date.now() + LIMITS_ANSWER_MS);
      })
      .catch(() => {
        // Sans réponse, l'annonce publique suffit ; on redemande un peu plus tard.
        this.limitAnswers.set(to, { limits: null }, Date.now() + LIMITS_RETRY_MS);
      })
      .finally(() => this.askingLimits.delete(to));
  }

  /** Un broadcast part vers chaque voisin : il attend leurs limites de lien et de broadcast. */
  private paceBroadcast(): Promise<void> {
    if (!this.pacer) return Promise.resolve();
    return this.pacer.acquire("broadcast", () =>
      [...this.peers].flatMap(([nodeId, { limits }]) =>
        limits
          ? [
              { key: `link:${nodeId}`, rate: limits.perLink },
              { key: `broadcast:${nodeId}`, rate: limits.broadcasts },
            ]
          : [],
      ),
    );
  }

  private nextHopFor(nodeId: string): string | undefined {
    if (this.peers.has(nodeId)) return nodeId;
    const route = this.router.get(nodeId);
    return route && this.peers.has(route.nextHop) ? route.nextHop : undefined;
  }

  private publicKeyOf(nodeId: string): PublicKeyJwk | undefined {
    if (nodeId === this.nodeId) return this.identity.publicKey;
    return this.peers.get(nodeId)?.publicKey ?? this.router.get(nodeId)?.advert.publicKey;
  }

  // --- Messages ---

  /**
   * Signe un message de ce nœud. Avec `recipient`, son corps est chiffré pour cette clé.
   */
  private async sign(
    stamps: Stamps,
    { body, avoid }: { body: unknown; avoid?: string[] },
    recipient?: PublicKeyJwk,
  ): Promise<PlexusEnvelope> {
    const envelope = await signEnvelope(
      this.identity,
      stamps,
      body,
      this.config.maxHops,
      avoid,
      recipient,
    );
    // Nos propres messages, s'ils nous reviennent par un autre chemin, sont des doublons.
    this.seen.markIfNew(envelope.msgId, envelope.emitAt);
    return envelope;
  }

  /**
   * Envoie un message de ce nœud à un autre, corps chiffré pour lui. Sans route (donc sans sa
   * clé), le message attend en brouillon. Se résout quand le message a quitté le nœud.
   */
  private async emit(
    stamps: Omit<Stamps, "from">,
    body: unknown,
    avoid: string[] = [],
  ): Promise<void> {
    const draft: Draft = {
      stamps: { from: this.nodeId, ...stamps },
      body,
      avoid: checkAvoid(avoid),
    };
    const key = this.publicKeyOf(draft.stamps.to);
    if (!key || !this.nextHopFor(draft.stamps.to)) return this.enqueue(draft);
    const envelope = await this.sign(draft.stamps, draft, key);
    // La route a pu disparaître pendant le chiffrement.
    const nextHop = this.nextHopFor(draft.stamps.to);
    if (!nextHop) throw new PlexusNoRouteError(draft.stamps.to);
    this.sendTo(nextHop, envelope);
  }

  private sendTo(nodeId: string, message: PlexusEnvelope | ControlFrame): void {
    const peer = this.peers.get(nodeId);
    if (!peer) throw new PlexusNoRouteError(nodeId);
    peer.link.send(JSON.stringify(message));
  }

  private sendFrame(nodeId: string, frame: ControlFrame): void {
    try {
      this.sendTo(nodeId, frame);
    } catch (error) {
      this.error$.next({ context: `routes to ${nodeId}`, error });
    }
  }

  /**
   * Fait partir un message vers sa destination, ou le met en file en attendant une route.
   * La promesse se résout quand le message a quitté le nœud.
   */
  private dispatch(envelope: PlexusEnvelope): Promise<void> {
    const nextHop = this.nextHopFor(envelope.stamps.to);
    if (nextHop) {
      try {
        this.sendTo(nextHop, envelope);
        return Promise.resolve();
      } catch (error) {
        return Promise.reject(error);
      }
    }
    return this.enqueue(envelope);
  }

  private enqueue(item: Outgoing): Promise<void> {
    return new Promise((resolve, reject) => {
      const evicted = this.pending.enqueue(item, { resolve, reject });
      if (evicted) {
        this.dropOutgoing(evicted.item, "noRoute");
        evicted.reject(new PlexusNoRouteError(evicted.item.stamps.to));
      }
    });
  }

  /**
   * Une route vers `nodeId` vient d'apparaître, et avec elle sa clé : chiffre et signe les
   * brouillons qui l'attendaient, et envoie le tout.
   */
  private async flushPending(nodeId: string): Promise<void> {
    const key = this.publicKeyOf(nodeId);
    if (!key || !this.nextHopFor(nodeId)) return;
    for (const message of this.pending.drain(nodeId)) {
      try {
        const { item } = message;
        const envelope = isEnvelope(item) ? item : await this.sign(item.stamps, item, key);
        const nextHop = this.nextHopFor(nodeId);
        if (!nextHop) throw new PlexusNoRouteError(nodeId);
        this.sendTo(nextHop, envelope);
        message.resolve();
      } catch (error) {
        message.reject(error instanceof Error ? error : new Error(String(error)));
      }
    }
  }

  private async receive(from: string, data: string): Promise<void> {
    let frame: unknown;
    try {
      frame = JSON.parse(data);
    } catch (error) {
      this.error$.next({ context: `receive from ${from}`, error });
      return;
    }
    const peer = this.peers.get(from);
    if (peer) peer.lastSeen = Date.now();
    // Une trame porte `control` (routage entre voisins) ou est une enveloppe de message.
    const isControl = typeof frame === "object" && frame !== null && "control" in frame;
    const parsed = isControl
      ? ControlFrameSchema.safeParse(frame)
      : PlexusEnvelopeSchema.safeParse(frame);
    if (!parsed.success) {
      this.error$.next({
        context: `receive from ${from}`,
        error: new Error(`Malformed message: ${z.prettifyError(parsed.error)}`),
      });
    } else if ("control" in parsed.data) {
      await this.receiveControl(from, parsed.data);
    } else {
      await this.receiveEnvelope(from, parsed.data);
    }
  }

  /**
   * Contrôles dans l'ordre du moins coûteux au plus coûteux : doublon, boucle, sauts, fenêtre
   * anti-rejeu, signature de l'émetteur d'origine, chaîne d'attestations des relais. Le `msgId`
   * n'est retenu qu'une fois tout vérifié, pour qu'une copie falsifiée ne bloque pas l'authentique.
   */
  private async receiveEnvelope(from: string, envelope: PlexusEnvelope): Promise<void> {
    if (this.seen.has(envelope.msgId)) return;
    const relays = envelope.hops.map((hop) => hop.nodeId);
    if (envelope.stamps.from === this.nodeId || relays.includes(this.nodeId)) {
      return this.drop(envelope, "loop");
    }
    if (envelope.hops.length + 1 > this.hopLimit(envelope)) return this.drop(envelope, "maxHops");
    if (Math.abs(Date.now() - envelope.emitAt) > this.config.replayWindowMs) {
      return this.reject(from, envelope, "expired");
    }
    // Un message adressé à un nœud est toujours chiffré ; un broadcast, jamais.
    const addressed = envelope.stamps.to !== BROADCAST;
    const sealed = envelope.sealed !== undefined;
    if (addressed !== sealed || (sealed && envelope.body !== undefined)) {
      return this.reject(from, envelope, "badPayload");
    }
    // Clé déjà connue (pair direct, annonce de route) ou, à défaut, celle portée par l'enveloppe.
    const key =
      this.publicKeyOf(envelope.stamps.from) ?? (await this.fingerprints.senderKey(envelope));
    if (!key) return this.reject(from, envelope, "unknownSender");
    if (!(await verifyEnvelope(envelope, key))) return this.reject(from, envelope, "badSignature");
    const path = await verifyHops(envelope, from, this.fingerprints);
    if (!path) return this.reject(from, envelope, "badRoute");
    if (!this.seen.markIfNew(envelope.msgId, envelope.emitAt)) return;
    const refusal = this.admit(envelope);
    if (refusal) return this.refuse(from, envelope, refusal);

    const { to } = envelope.stamps;
    if (to === this.nodeId || to === BROADCAST) await this.deliver(from, envelope, path);
    if (to === BROADCAST) await this.flood(from, envelope);
    else if (to !== this.nodeId) await this.relay(from, envelope);
  }

  /** Utilisateur émetteur, pour les limites de débit : un nœud sans utilisateur connu compte seul. */
  private originOf(nodeId: string): string {
    return this.userOf(nodeId)?.certificate.userId ?? `node:${nodeId}`;
  }

  /**
   * Ni moi, ni un utilisateur dont la confiance est acquise : l'un de ses nœuds est pair direct
   * depuis `rate.strangerMs`, ou il l'a été avant (`setKnownUsers`).
   */
  private isStranger(origin: string): boolean {
    if (!this.limiter || origin === this.userId) return false;
    return !this.knownUsers.has(origin) && !this.trustEarned(origin);
  }

  /** L'un des nœuds de cet utilisateur est pair direct depuis `rate.strangerMs`. */
  private trustEarned(userId: string): boolean {
    if (!this.limiter) return false;
    const now = Date.now();
    for (const peer of this.peers.values()) {
      if (peer.user.certificate.userId !== userId) continue;
      if (now - peer.since >= this.limiter.limits.strangerMs) return true;
    }
    return false;
  }

  /** Limite par origine d'un message vérifié : `undefined` s'il passe. */
  private admit(envelope: PlexusEnvelope): Refusal | undefined {
    if (!this.limiter) return undefined;
    const { from, to, replyTo } = envelope.stamps;
    // Réponse à l'une de mes requêtes : son débit est celui de mes propres requêtes.
    if (to === this.nodeId && replyTo) return undefined;
    const origin = this.originOf(from);
    const kind = to === BROADCAST ? "broadcast" : to === this.nodeId ? "delivered" : "relayed";
    return this.limiter.admit(origin, kind, this.isStranger(origin), envelope.stamps.type, {
      nodeId: from,
      direct: this.peers.has(from),
    });
  }

  /** Abandonne un message hors limite ; une requête reçoit `RATE_LIMITED`, tant que c'est raisonnable. */
  private refuse(via: string, envelope: PlexusEnvelope, { retryAfter }: Refusal): void {
    const { stamps } = envelope;
    // Le voisin dépasse lui-même sa limite par origine : il est prévenu. Une origine lointaine ne
    // l'est pas : son relais n'y peut rien.
    if (stamps.from === via) this.slowDown(via, retryAfter);
    const request = stamps.to === this.nodeId && stamps.requestId && !stamps.replyTo;
    if (request && this.limiter?.mayRefuse(this.originOf(stamps.from))) {
      this.emit(
        { to: stamps.from, type: stamps.type, replyTo: stamps.requestId, error: true },
        { error: "RATE_LIMITED", type: stamps.type, retryAfter },
        envelope.avoid ?? [],
      ).catch((error) => this.error$.next({ context: `reply to ${stamps.from}`, error }));
    }
    this.drop(envelope, "rateLimited");
  }

  /**
   * Trame écartée par la limite par lien. Une fois par seconde au plus : signalée, et le voisin
   * prévenu (`slowDown`). À la troisième seconde de dépassement en une minute, le lien est fermé et
   * le voisin refusé en lien direct pendant `banMs`.
   */
  private reportLinkLimit(nodeId: string): void {
    const now = Date.now();
    if (now - (this.linkReports.get(nodeId) ?? 0) < 1_000) return;
    this.linkReports.set(nodeId, now);
    const strikes = (this.linkStrikes.get(nodeId) ?? []).filter(
      (at) => now - at < STRIKE_WINDOW_MS,
    );
    strikes.push(now);
    this.linkStrikes.set(nodeId, strikes);
    const limits = this.limiter?.limits;
    if (limits && strikes.length >= MAX_LINK_STRIKES) {
      this.banned.set(nodeId, true, now + limits.banMs);
      this.error$.next({
        context: `rate limit ${nodeId}`,
        error: new Error(
          `${nodeId} kept exceeding this node's per-link rate limit: link closed, refused for ${limits.banMs} ms`,
        ),
      });
      this.peers.get(nodeId)?.link.close();
      return;
    }
    this.error$.next({
      context: `rate limit ${nodeId}`,
      error: new Error(`Frames from ${nodeId} exceed this node's per-link rate limit`),
    });
    this.slowDown(nodeId, this.limiter?.linkRetryAfter(nodeId) ?? 0);
  }

  /** Demande à un voisin direct de ralentir, une fois par seconde au plus. */
  private slowDown(nodeId: string, retryAfter: number): void {
    const now = Date.now();
    if (!this.peers.has(nodeId) || now - (this.slowDowns.get(nodeId) ?? 0) < 1_000) return;
    this.slowDowns.set(nodeId, now);
    const pause = Math.min(MAX_SLOW_DOWN_MS, Math.max(0, Math.ceil(retryAfter)));
    this.sendFrame(nodeId, { control: "slowDown", retryAfter: pause });
  }

  /** Nombre maximal de liens traversés : celui de l'émetteur, plafonné par le nôtre. */
  private hopLimit(envelope: PlexusEnvelope): number {
    return Math.min(envelope.maxHops, this.config.maxHops);
  }

  /** Ajoute l'attestation de ce nœud : « reçu de `from` ». */
  private async forwarded(
    from: string,
    envelope: PlexusEnvelope,
  ): Promise<PlexusEnvelope | undefined> {
    // Lien suivant : envelope.hops.length + 2 liens traversés au total.
    if (envelope.hops.length + 2 > this.hopLimit(envelope)) {
      this.drop(envelope, "maxHops");
      return undefined;
    }
    return attestHop(this.identity, envelope, from);
  }

  /** Inonde les voisins, sauf la source, les nœuds déjà traversés et ceux à éviter. */
  private async flood(from: string, envelope: PlexusEnvelope): Promise<void> {
    const next = await this.forwarded(from, envelope);
    if (!next) return;
    const skip = new Set([
      from,
      envelope.stamps.from,
      ...envelope.hops.map((hop) => hop.nodeId),
      ...(envelope.avoid ?? []),
    ]);
    for (const nodeId of [...this.peers.keys()]) {
      if (!skip.has(nodeId)) this.relayTo(nodeId, next);
    }
  }

  /**
   * Relaie vers le prochain saut de la table de routage. Le routage reste décidé saut par saut :
   * si ce prochain saut est à éviter, le message part quand même et le destinataire le verra.
   */
  private async relay(from: string, envelope: PlexusEnvelope): Promise<void> {
    const next = await this.forwarded(from, envelope);
    // Abandon déjà signalé par `onMessageDropped` en cas d'expiration en file.
    if (next) this.dispatch(next).catch(() => undefined);
  }

  private relayTo(nodeId: string, envelope: PlexusEnvelope): void {
    try {
      this.sendTo(nodeId, envelope);
    } catch (error) {
      this.error$.next({ context: `relay to ${nodeId}`, error });
    }
  }

  private drop(envelope: PlexusEnvelope, reason: DropReason): void {
    this.messageDropped$.next({ stamps: envelope.stamps, envelope, reason });
  }

  private dropOutgoing(item: Outgoing, reason: DropReason): void {
    if (isEnvelope(item)) this.drop(item, reason);
    else this.messageDropped$.next({ stamps: item.stamps, reason });
  }

  private reject(from: string, envelope: PlexusEnvelope, reason: DropReason): void {
    this.drop(envelope, reason);
    this.error$.next({
      context: `receive from ${from}`,
      error: new Error(
        `Rejected message ${envelope.msgId} claiming to come from ${envelope.stamps.from}: ${reason}`,
      ),
    });
  }

  private async deliver(from: string, envelope: PlexusEnvelope, path: string[]): Promise<void> {
    const { stamps } = envelope;
    let body = envelope.body;
    if (envelope.sealed) {
      try {
        body = await openEnvelope(this.identity, envelope);
      } catch {
        return this.reject(from, envelope, "badPayload");
      }
    }
    const avoid = envelope.avoid ?? [];
    const route: MessageRoute = { path, avoid, crossed: path.filter((id) => avoid.includes(id)) };
    if (route.crossed.length > 0) this.routeViolation$.next({ envelope, route });
    const sender = this.userOf(stamps.from);
    const user = sender && summarize(sender);
    // Les copies d'un même envoi logique viennent du même utilisateur, pas forcément du même nœud.
    const dedupKey =
      stamps.dedupId !== undefined
        ? JSON.stringify([user?.userId ?? stamps.from, stamps.type, stamps.dedupId])
        : undefined;
    const expiresAt = Date.now() + this.config.replayWindowMs;
    if (stamps.type === SIGNAL_MESSAGE && !stamps.replyTo && !stamps.requestId) {
      if (stamps.to === this.nodeId) this.receiveMeshSignal(stamps.from, body);
    } else if (stamps.replyTo) {
      this.handleResponse(stamps, body, route);
    } else if (stamps.requestId) {
      this.handleRequest(stamps, body, user, route, dedupKey);
    } else if (dedupKey !== undefined && this.dedupMessages.has(dedupKey)) {
      this.drop(envelope, "duplicate");
    } else {
      if (dedupKey !== undefined) this.dedupMessages.set(dedupKey, true, expiresAt);
      this.messageReceived$.next({ stamps, body, user, route });
    }
  }

  private handleRequest(
    stamps: Stamps,
    body: unknown,
    user: UserSummary | undefined,
    route: MessageRoute,
    dedupKey?: string,
  ): void {
    const requestId = stamps.requestId as string;
    const origin = user?.userId ?? `node:${stamps.from}`;
    if (stamps.type === LIMITS_REQUEST) {
      // Utilisateur pas encore connu (son annonce de route n'est pas arrivée) : la base globale
      // serait une réponse fausse, gardée 5 min. Une erreur le fait redemander plus tard.
      if (!user) {
        this.emit(
          { to: stamps.from, type: stamps.type, replyTo: requestId, error: true },
          { error: "UNKNOWN_ORIGIN", type: stamps.type },
          route.avoid,
        ).catch((error) => this.error$.next({ context: `reply to ${stamps.from}`, error }));
        return;
      }
      // Ce que j'accepte de l'utilisateur vérifié qui le demande, surcharge comprise : chiffré de
      // bout en bout comme toute réponse, personne d'autre ne l'apprend.
      const limits =
        this.limiter?.limitsFor(origin, {
          nodeId: stamps.from,
          direct: this.peers.has(stamps.from),
        }) ?? null;
      this.emit(
        { to: stamps.from, type: stamps.type, replyTo: requestId },
        limits,
        route.avoid,
      ).catch((error) => this.error$.next({ context: `reply to ${stamps.from}`, error }));
      return;
    }
    let answered = false;
    let release: (() => void) | undefined;
    const respond = (responseBody: unknown, error: boolean) => {
      if (answered) return;
      answered = true;
      release?.();
      this.emit(
        { to: stamps.from, type: stamps.type, replyTo: requestId, ...(error && { error }) },
        responseBody,
        route.avoid,
      ).catch((cause) => this.error$.next({ context: `reply to ${stamps.from}`, error: cause }));
    };
    if (dedupKey !== undefined) {
      // Copie d'une requête déjà reçue : même réponse, sans rappeler le handler.
      const known = this.dedupRequests.get(dedupKey);
      if (known) {
        if (known.outcome) respond(known.outcome.body, known.outcome.error);
        else known.waiters.push(respond);
        return;
      }
      if (!this.holdRequestSlot(origin, (done) => (release = done))) {
        respond({ error: "RATE_LIMITED", type: stamps.type }, true);
        return;
      }
      const entry: DedupRequest = { waiters: [] };
      this.dedupRequests.set(dedupKey, entry, Date.now() + this.config.replayWindowMs);
      const original = respond;
      const settle = (responseBody: unknown, error: boolean) => {
        if (entry.outcome) return;
        entry.outcome = { body: responseBody, error };
        original(responseBody, error);
        for (const waiter of entry.waiters.splice(0)) waiter(responseBody, error);
      };
      this.request$.next({
        stamps,
        body,
        user,
        route,
        reply: (responseBody) => settle(responseBody, false),
        fail: (payload) => settle(payload, true),
      });
      return;
    }
    if (!this.holdRequestSlot(origin, (done) => (release = done))) {
      respond({ error: "RATE_LIMITED", type: stamps.type }, true);
      return;
    }
    this.request$.next({
      stamps,
      body,
      user,
      route,
      reply: (responseBody) => respond(responseBody, false),
      fail: (payload) => respond(payload, true),
    });
  }

  /**
   * Prend une place parmi les requêtes en cours de cette origine. Elle est rendue à la réponse,
   * ou au plus tard après `REQUEST_SLOT_MS` si le handler ne répond jamais.
   */
  private holdRequestSlot(origin: string, onHeld: (release: () => void) => void): boolean {
    const limiter = this.limiter;
    if (!limiter) return true;
    if (!limiter.startRequest(origin)) return false;
    let held = true;
    const timer = setTimeout(() => done(), REQUEST_SLOT_MS);
    (timer as { unref?: () => void }).unref?.();
    const done = () => {
      if (!held) return;
      held = false;
      clearTimeout(timer);
      limiter.endRequest(origin);
    };
    onHeld(done);
    return true;
  }

  private handleResponse(stamps: Stamps, body: unknown, route: MessageRoute): void {
    const requestId = stamps.replyTo as string;
    const pending = this.pendingRequests.get(requestId);
    // Seul le destinataire de la requête peut y répondre.
    if (!pending || pending.to !== stamps.from) return;
    if (stamps.error) {
      this.replies.reject(requestId, new PlexusRemoteError(requestId, body));
      return;
    }
    this.replies.resolve(requestId, body);
    this.response$.next({
      requestId,
      stamps,
      body,
      latency: Date.now() - pending.sentAt,
      route,
    });
  }

  /** Plafond mémoire de déduplication atteint : signalé au plus une fois par minute. */
  private reportDedupOverflow(): void {
    const now = Date.now();
    if (now - this.lastOverflowReport < 60_000) return;
    this.lastOverflowReport = now;
    this.error$.next({
      context: "dedup",
      error: new Error("Duplicate detection memory is full: unexpired entries are being forgotten"),
    });
  }

  private assertJoined(): void {
    if (!this.joined) throw new PlexusStateError("Call join() before sending messages");
  }
}

/** Requête porteuse d'un `dedupId` : sa réponse une fois connue, et les copies qui l'attendent. */
interface DedupRequest {
  outcome?: { body: unknown; error: boolean };
  waiters: ((body: unknown, error: boolean) => void)[];
}

/** `dedupId` dans les stamps seulement s'il est fourni. */
function dedup(dedupId: string | undefined): { dedupId?: string } {
  return dedupId === undefined ? {} : { dedupId };
}

type UnsignedPresence = Omit<PresenceEntry, "publicKey" | "signature">;
type UnsignedSignal = Omit<SignalMessage, "publicKey" | "signature">;

/** Retire les clés à `undefined`, pour qu'elles ne masquent pas les valeurs par défaut. */
function definedOnly<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(value).filter(([, entry]) => entry !== undefined),
  ) as Partial<T>;
}

function presenceBytes(entry: UnsignedPresence): Uint8Array<ArrayBuffer> {
  return canonicalBytes([
    "plexus-presence",
    entry.nodeId,
    entry.instanceId,
    entry.user.certificate.signature,
    entry.user.profile.signature,
    entry.freeSlots,
    entry.publishedAt,
  ]);
}

function signalBytes(message: UnsignedSignal): Uint8Array<ArrayBuffer> {
  return canonicalBytes([
    "plexus-signal",
    message.from,
    message.fromInstanceId,
    message.fromUser.certificate.signature,
    message.fromUser.profile.signature,
    message.to,
    message.sessionId,
    message.kind,
    message.sdp ?? "",
    message.sentAt,
  ]);
}

/** Un lobby se reconnaît à ses méthodes ; des options n'en ont pas. */
function isLobby(value: unknown): value is Lobby {
  return typeof (value as Lobby | undefined)?.announce === "function";
}

/** Une offre de l'application à laquelle personne n'a encore répondu. */
const isOpenOffer = ({ role, remote, minimal }: Session): boolean =>
  role === "offer" && !remote && !minimal?.answered;

const notForThisNode = () => new PlexusStateError("Signal not addressed to this node");

function remoteOf(message: IncomingOffer): Remote {
  return {
    nodeId: message.from,
    instanceId: message.fromInstanceId,
    publicKey: message.publicKey,
    user: message.fromUser,
  };
}

function candidateOf(nodeId: string, publicKey: PublicKeyJwk, user: PlexusUser): PeerCandidate {
  return { nodeId, publicKey, ...summarize(user) };
}

/** Un signal n'est traité que s'il est signé par la clé dont `from` est l'empreinte. */
async function isAuthenticSignal(message: SignalMessage): Promise<boolean> {
  const nodeId = await PlexusIdentity.nodeIdOf(message.publicKey).catch(() => null);
  return (
    nodeId === message.from &&
    (await PlexusIdentity.verify(message.publicKey, signalBytes(message), message.signature))
  );
}
