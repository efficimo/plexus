import { Observable, ObservableValue, type SubscriptionInterface } from "@efficimo/observable";
import { PlexusStateError } from "../errors.js";
import type { PlexusIdentity } from "../identity/PlexusIdentity.js";
import type { IdentityStoreMode } from "../identity/stores/detect.js";
import type { ReadonlyObservable, ReadonlyObservableValue } from "../observable.js";
import { Plexus } from "../Plexus.js";
import { checkTypeRate, type TypeRate } from "../rate/limits.js";
import {
  type HandlerScope,
  handlerKey,
  handlerKeys,
  SCOPE_SEPARATOR,
  type TabLink,
  type TabRole,
} from "../tabs/protocol.js";
import type {
  AcceptSignalOptions,
  Capacity,
  CreateOfferOptions,
  DropReason,
  MessageRoute,
  PeerCandidate,
  PlexusEnvelope,
  SessionSettled,
  Stamps,
} from "../types.js";
import {
  type Channel,
  type ChannelContract,
  type ChannelDefaults,
  crossedError,
  MeshChannel,
} from "./channel.js";
import { KeyHolder, RESERVED_PREFIX } from "./devices.js";
import {
  Directory,
  type Me,
  type Message,
  type Peer,
  type RequestOptions,
  type SendOptions,
  type User,
} from "./handles.js";
import type { MeshPort } from "./port.js";
import { PlexusValidationError } from "./schema.js";
import { SeenBook, type SeenOptions, type SeenUser } from "./seen.js";
import { type SeenStorage, SeenSync } from "./seenStore.js";
import {
  MessageFeed,
  type MessageObserver,
  type MessageSubscription,
  type Report,
  Subscription,
} from "./stream.js";

/**
 * Une offre à remettre par l'application (`Mesh.createOffer`). `peer` se résout à l'ouverture du
 * lien, ou échoue avec la raison de l'échec (expirée, annulée, refusée…).
 */
export interface MeshOffer {
  sessionId: string;
  /** À transmettre tel quel à l'autre nœud, qui le passe à `acceptSignal`. */
  signal: Uint8Array;
  expiresAt: number;
  peer: Promise<Peer>;
  /** Abandonne l'offre ; faux si elle n'était plus en cours. */
  cancel(): Promise<boolean>;
}

/**
 * Résultat de `Mesh.acceptSignal`. `answer` : la réponse à remettre à l'auteur de l'offre ;
 * `peer` se résout quand il l'aura reçue et que le lien s'ouvre. `from` manque pour une offre
 * minimale, qui n'annonce au plus qu'un `label` non vérifié : `peer` dira qui c'était.
 * `connected` : le lien est ouvert.
 */
export type MeshAcceptance =
  | {
      kind: "answer";
      from?: PeerCandidate;
      label?: string;
      signal: Uint8Array;
      peer: Promise<Peer>;
    }
  | { kind: "connected"; peer: Peer };

type SignalPort = Required<
  Pick<MeshPort, "createOffer" | "acceptSignal" | "cancelOffer" | "onSessionSettled">
>;

/** Traite une requête : la valeur retournée répond, une exception fait échouer la requête. */
export type RequestHandler<T = unknown, R = unknown> = (request: Message<T>) => R | Promise<R>;

/** Destinataire d'un envoi : un pair, tous les nœuds d'un utilisateur, ou un `nodeId`. */
export type Recipient = Peer | User | string;

/**
 * Où sont gardées les clés : `provided` quand l'application les a fournies, `invited` pour un
 * appareil invité, qui n'a pas la clé utilisateur mais un certificat signé par elle.
 */
export interface StorageModes {
  user: IdentityStoreMode | "provided" | "invited";
  node: IdentityStoreMode | "provided";
}

export interface MeshOptions {
  /** Renseigné par `Plexus.connect`. */
  storage?: StorageModes;
  /**
   * Clé utilisateur : `me.user.setProfile`, `inviteDevice`, `exportBackup`, et réponses aux autres
   * nœuds de l'utilisateur qui ne la détiennent pas.
   */
  userIdentity?: PlexusIdentity;
  /** Nœuds à éviter par défaut pour chaque envoi. */
  avoid?: string[];
  /** Carnet des utilisateurs vus (`seen`). `false` : seulement ceux en ligne. */
  seen?: false | SeenOptions;
  /** Où ranger le carnet d'une session à l'autre. Défaut : nulle part (mémoire). */
  seenStorage?: SeenStorage;
  /** Renseigné par `Plexus.connect` quand les onglets du navigateur partagent un nœud. */
  tabs?: TabLink;
  /**
   * Le `Plexus` de ce nœud quand `port` n'en est pas un mais l'enveloppe, ou `undefined` si cet
   * onglet ne porte pas le nœud en ce moment.
   */
  plexus?: () => Plexus | undefined;
}

export interface HandleOptions {
  /**
   * Cet onglet doit être le seul du navigateur à traiter ce type : `handle` lève si un autre
   * onglet le traite déjà, et les autres onglets ne pourront plus le déclarer.
   */
  exclusive?: boolean;
  /**
   * Limite de débit propre à ce type, à l'arrivée : elle remplace `rate.types[type]` et
   * `rate.perOrigin` pour les messages et requêtes adressés à ce nœud (`docs/rate-limit.md`).
   * Annoncée aux pairs sauf `announce: false`. Entre onglets, celle de l'onglet qui reçoit
   * les requêtes du type (le plus ancien) s'applique.
   */
  rate?: TypeRate;
}

/** Flux de diagnostic : utiles pour comprendre, inutiles pour faire fonctionner l'application. */
export interface Diagnostics {
  readonly errors: ReadonlyObservable<{ context: string; error: unknown }>;
  readonly dropped: ReadonlyObservable<{
    stamps: Stamps;
    envelope?: PlexusEnvelope;
    reason: DropReason;
  }>;
  readonly routeViolations: ReadonlyObservable<{ envelope: PlexusEnvelope; route: MessageRoute }>;
  readonly capacity: ReadonlyObservableValue<Capacity>;
}

/** Erreur renvoyée à l'appelant quand aucun onglet ni handler ne traite le type demandé. */
export const NO_HANDLER = "NO_HANDLER";

/** Erreur renvoyée à l'appelant quand le schéma du canal refuse le corps de sa requête. */
export const INVALID = "INVALID";

/** Contrôles d'un handler de canal : la requête avant le handler, sa réponse après. */
export interface HandlerChecks {
  parse?(message: Message): Promise<Message>;
  check?(response: unknown): Promise<unknown>;
}

/** Ce qu'un canal ou une portée ajoute à un handler (`Mesh.register`). @internal */
export interface Registration {
  checks?: HandlerChecks;
  /** Absente : pour tous. */
  scope?: HandlerScope;
  /** Le message remis au handler et à `.catch`, à la forme de la portée. */
  shape?: (message: Message) => unknown;
}

function scopeLabel(scope?: HandlerScope): string {
  if (!scope) return "";
  return "node" in scope ? ` for node ${scope.node}` : ` for user ${scope.user}`;
}

function errorPayload(error: unknown): { error: string } {
  return { error: error instanceof Error ? error.message : String(error) };
}

/**
 * Le maillage vu par l'application : qui est là (`peers`, `users`, `me`), ce qui arrive
 * (`messages`), et de quoi écrire (`broadcast`, `handle`, `peer.send`…). Façade sur un nœud
 * (`port`) : un `Plexus`, accessible par `plexus` pour tout ce qu'elle ne couvre pas.
 */
export class Mesh {
  readonly peers: ReadonlyObservableValue<Peer[]>;
  readonly users: ReadonlyObservableValue<User[]>;
  /**
   * Utilisateurs connus, en ligne ou non : ceux en ligne d'abord, puis du plus récemment vu au
   * plus ancien. Pour leur écrire, passer par `users`.
   */
  readonly seen: ReadonlyObservableValue<SeenUser[]>;
  readonly me: Me;
  readonly diagnostics: Diagnostics;
  readonly storage: StorageModes;

  private readonly directory: Directory;
  private readonly seenBook: SeenBook;
  private readonly seenSync?: SeenSync;
  /** Dernière liste de confiance rendue au nœud (`setKnownUsers`). */
  private sharedTrust = "";
  private readonly messages$: MessageFeed;
  private readonly errors$ = new Observable<{ context: string; error: unknown }>();
  /** Par clé (`handlerKey` : type et portée). */
  private readonly handlers = new Map<
    string,
    {
      handler: (message: unknown) => unknown;
      subscription: Subscription<unknown>;
      checks: HandlerChecks;
      shape: (message: Message) => unknown;
      rate?: TypeRate;
    }
  >();
  private readonly subscriptions: SubscriptionInterface[];
  private readonly avoid: string[];
  private readonly keyHolder?: KeyHolder;
  private readonly tabs?: TabLink;
  private readonly local?: () => Plexus | undefined;

  constructor(
    /** Le nœud sous la façade : routes détaillées (`nodes`), requêtes et réponses brutes… */
    readonly port: MeshPort,
    options: MeshOptions = {},
  ) {
    this.avoid = options.avoid ?? [];
    this.storage = options.storage ?? { user: "provided", node: "provided" };
    this.tabs = options.tabs;
    this.local = options.plexus;
    const tabs = options.tabs;
    this.keyHolder =
      options.userIdentity &&
      new KeyHolder(options.userIdentity, port, (secret, expiresAt) =>
        tabs?.claimInvite(secret, expiresAt),
      );
    const role = tabs?.role ?? new ObservableValue<TabRole>("gateway");
    const report: Report = (context, error) => this.errors$.next({ context, error });
    this.messages$ = new MessageFeed(report);
    this.directory = new Directory(
      port,
      { avoid: this.avoid },
      role,
      this.keyHolder,
      report,
      this.messages$,
      (type, handler, registration) => this.register(type, handler, {}, registration),
    );
    this.peers = this.directory.peers$;
    this.users = this.directory.users$;
    this.seenBook = new SeenBook(() => port.userId, options.seen);
    this.seenBook.observe(port.users.getValue(), port.nodes.getValue());
    this.seen = this.seenBook.users;
    if (options.seenStorage && options.seen !== false) {
      this.seenSync = new SeenSync(
        this.seenBook,
        options.seenStorage,
        () => role.getValue() === "gateway",
        report,
      );
      // Rangée seulement : sans stockage, la confiance d'une session lui suffit.
      void this.seenSync.load().then(() => this.shareTrust());
    }
    this.me = this.directory.me;
    this.diagnostics = {
      errors: this.errors$,
      dropped: port.onMessageDropped,
      routeViolations: port.onRouteViolation,
      capacity: port.capacity,
    };
    this.subscriptions = [
      port.onError.subscribe((error) => this.errors$.next(error)),
      port.users.subscribe((users) => {
        const gained = this.seenBook.observe(users, port.nodes.getValue());
        this.seenSync?.changed(gained);
        this.shareTrust();
      }),
      this.seenBook.users.subscribe(() => this.seenSync?.changed(true)),
      port.onMessageReceived.subscribe(({ stamps, body, user, route }) => {
        const from = this.directory.peerFor(stamps.from, user?.userId, route.path.length + 1);
        const message = { from, type: stamps.type, body, route };
        from.messages$.next(message);
        this.messages$.next(message);
        const crossed = crossedError(message);
        if (crossed) {
          from.messages$.fail(crossed);
          this.messages$.fail(crossed);
        }
      }),
      port.onMessageDropped.subscribe(({ stamps, reason }) => {
        // Seulement ce qui m'était destiné : pas mes propres envois, ni ce que je relayais.
        const mine = stamps.to === this.me.nodeId || stamps.to === "broadcast";
        if (!mine || stamps.from === this.me.nodeId) return;
        this.messages$.fail({
          kind: "dropped",
          type: stamps.type,
          claimedFrom: stamps.from,
          reason,
        });
      }),
      port.onRequest.subscribe(({ stamps, body, user, route, reply, fail }) => {
        if (stamps.type.startsWith(RESERVED_PREFIX)) {
          // Requêtes d'appareils : traitées ici, jamais par l'application.
          const handled = this.keyHolder?.handle(stamps.type, stamps.from, user?.userId, body);
          if (!handled) {
            fail({ error: this.keyHolder ? NO_HANDLER : "NO_USER_KEY", type: stamps.type });
            return;
          }
          handled.then(reply, (error) => fail(errorPayload(error)));
          return;
        }
        // Le plus précis répond : le handler de ce nœud, de son utilisateur, puis de tous.
        const entry = handlerKeys(stamps.type, stamps.from, user?.userId)
          .map((key) => this.handlers.get(key))
          .find((found) => found !== undefined);
        if (!entry) {
          fail({ error: NO_HANDLER, type: stamps.type });
          return;
        }
        const { handler, subscription, checks, shape } = entry;
        const received = {
          from: this.sender(stamps, user?.userId, route),
          type: stamps.type,
          body,
          route,
        };
        void (async () => {
          let message: Message = received;
          try {
            if (checks.parse) message = await checks.parse(received);
          } catch (error) {
            if (error instanceof PlexusValidationError) {
              fail({ error: INVALID, type: stamps.type });
              subscription.fail({
                kind: "invalid",
                message: shape(received),
                issues: error.issues,
              });
            } else {
              fail(errorPayload(error));
            }
            return;
          }
          // Le handler et `.catch` voient le message à la forme de leur portée.
          const shaped = shape(message);
          if (message.route.crossed.length > 0) {
            subscription.fail({ kind: "crossed", message: shaped, crossed: message.route.crossed });
          }
          try {
            const response = await handler(shaped);
            // La réponse du handler est validée avant de partir : son bug, attrapé ici.
            reply(checks.check ? await checks.check(response) : response);
          } catch (error) {
            fail(errorPayload(error));
            subscription.fail({ kind: "handler", message: shaped, error });
          }
        })();
      }),
    ];
  }

  /** Le `Plexus` sous la façade ; `PlexusStateError` si le nœud n'en est pas un. */
  get plexus(): Plexus {
    const local = this.local?.();
    if (local) return local;
    if (!(this.port instanceof Plexus)) {
      throw new PlexusStateError("This tab does not hold the node: it goes through another tab");
    }
    return this.port;
  }

  /**
   * Tous les messages reçus (hors requêtes, voir `handle`). `.catch` reçoit ce qui est arrivé à
   * des messages de tous types : `crossed`, `dropped` ; `.finally`, la fermeture du maillage.
   */
  subscribe(next: (message: Message) => void): MessageSubscription;
  subscribe(observer: MessageObserver): MessageSubscription;
  subscribe(arg: ((message: Message) => void) | MessageObserver): MessageSubscription {
    return this.messages$.subscribe(arg as MessageObserver);
  }

  /** Diffuse à tout le maillage, en clair. Retourne le nombre de pairs directs atteints. */
  broadcast(type: string, body?: unknown, options: SendOptions = {}): Promise<number> {
    return this.port.broadcast({
      type,
      body,
      avoid: options.avoid ?? this.avoid,
      dedupId: options.dedupId,
    });
  }

  /** Envoie à un pair, à tous les nœuds d'un utilisateur, ou à un `nodeId`. */
  send(to: Recipient, type: string, body?: unknown, options?: SendOptions): Promise<void> {
    if (typeof to !== "string") return to.send(type, body, options);
    return this.port.send({
      to,
      type,
      body,
      avoid: options?.avoid ?? this.avoid,
      dedupId: options?.dedupId,
    });
  }

  /** Requête à un pair, à un utilisateur (première réponse de ses nœuds), ou à un `nodeId`. */
  request<T = unknown>(
    to: Recipient,
    type: string,
    body?: unknown,
    options: RequestOptions = {},
  ): Promise<T> {
    if (typeof to !== "string") return to.request<T>(type, body, options);
    return this.port.request<T>({
      to,
      type,
      body,
      timeout: options.timeout,
      avoid: options.avoid ?? this.avoid,
      dedupId: options.dedupId,
    });
  }

  /**
   * Répond aux requêtes de type `type` de tous. Un seul handler par type ; une requête sans
   * handler échoue aussitôt côté appelant (`PlexusRemoteError`, `{ error: "NO_HANDLER" }`).
   * `peer.handle` et `user.handle` passent avant lui pour leur pair. Entre onglets d'un
   * navigateur, la requête va au plus ancien onglet qui a le handler le plus précis.
   */
  handle<T = unknown, R = unknown>(
    type: string,
    handler: RequestHandler<T, R>,
    options: HandleOptions = {},
  ): MessageSubscription<Message<T>> {
    return this.register(type, handler, options) as MessageSubscription<Message<T>>;
  }

  /**
   * `handle`, avec ce qu'y ajoutent les canaux et les portées : les contrôles d'un contrat (un
   * corps refusé fait échouer la requête, `INVALID`, et arrive dans `.catch`, `invalid` ; une
   * réponse refusée, dans `.catch`, `handler`), la portée (un nœud, un utilisateur) et la forme
   * du message remis au handler et à `.catch`.
   * @internal
   */
  register(
    type: string,
    handler: (message: never) => unknown,
    options: HandleOptions,
    { checks = {}, scope, shape = (message) => message }: Registration = {},
  ): MessageSubscription<unknown> {
    if (type.startsWith(RESERVED_PREFIX)) {
      throw new PlexusStateError(`"${RESERVED_PREFIX}" types are reserved`);
    }
    if (type.includes(SCOPE_SEPARATOR)) {
      throw new PlexusStateError("A message type cannot contain U+0000");
    }
    const key = handlerKey(type, scope);
    if (this.handlers.has(key)) {
      throw new PlexusStateError(
        `A handler is already registered for "${type}"${scopeLabel(scope)}`,
      );
    }
    if (options.rate) checkTypeRate(type, options.rate);
    const declaration = {
      exclusive: options.exclusive ?? false,
      ...(options.rate && { rate: { ...options.rate } }),
    };
    const declared = this.tabs?.register(key, declaration);
    const subscription: Subscription<unknown> = new Subscription<unknown>(
      {},
      () => {
        if (this.handlers.get(key)?.subscription !== subscription) return;
        this.handlers.delete(key);
        declared?.unsubscribe();
        if (!this.tabs && declaration.rate) this.publishRates();
      },
      (context, error) => this.errors$.next({ context, error }),
    );
    this.handlers.set(key, {
      handler: handler as (message: unknown) => unknown,
      subscription,
      checks,
      shape,
      rate: declaration.rate,
    });
    if (!this.tabs && declaration.rate) this.publishRates();
    return subscription;
  }

  /**
   * Sans onglets, le nœud est ici : ses limites par type suivent les handlers de ce `Mesh` (ceux
   * pour tous : une portée n'a pas de limite propre).
   */
  private publishRates(): void {
    const rates: Record<string, TypeRate> = {};
    for (const [key, { rate }] of this.handlers) if (rate) rates[key] = rate;
    this.port.setTypeRates?.(rates);
  }

  /**
   * Le canal d'un contrat (`defineChannel`) : le type est fixé, les corps typés, et ce qui arrive
   * validé par ses schémas. `defaults` : options d'envoi par défaut (`avoid`, `timeout`…).
   */
  channel<M, Q, R>(
    contract: ChannelContract<M, Q, R>,
    defaults: ChannelDefaults = {},
  ): Channel<M, Q, R> {
    return new MeshChannel(
      this,
      contract as ChannelContract<unknown, unknown, unknown>,
      defaults,
      (context, error) => this.errors$.next({ context, error }),
    ) as unknown as Channel<M, Q, R>;
  }

  /**
   * Une offre de lien à remettre par l'application, hors de tout lobby : son encodage (URL, QR
   * code…) et son transport lui reviennent. Le premier nœud qui y répond par `acceptSignal`
   * obtient une réponse, à rapporter ici par `acceptSignal` : le lien s'ouvre alors.
   */
  async createOffer(options: CreateOfferOptions = {}): Promise<MeshOffer> {
    const port = this.signalPort();
    const { sessionId, signal, expiresAt } = await port.createOffer(options);
    return {
      sessionId,
      signal,
      expiresAt,
      peer: this.settlement(port, sessionId),
      cancel: async () => port.cancelOffer(sessionId),
    };
  }

  /**
   * Un signal remis par l'application : une offre d'un autre nœud (rend la réponse à lui
   * rapporter), ou la réponse à une offre de ce nœud (ouvre le lien). Lève une erreur pour un
   * signal invalide, expiré, inattendu, ou un pair refusé par `acceptPeer`. Une offre minimale est
   * refusée sans `allowMinimal`. Pour montrer qui invite avant d'accepter : `inspectSignal`.
   */
  async acceptSignal(
    signal: Uint8Array,
    options: AcceptSignalOptions = {},
  ): Promise<MeshAcceptance> {
    const port = this.signalPort();
    // Le lien peut s'ouvrir avant que l'appel ne rende la main : rien de ce qui se passe entre-temps
    // ne doit être perdu.
    const early: SessionSettled[] = [];
    const watch = port.onSessionSettled.subscribe((settled) => early.push(settled));
    try {
      const accepted = await port.acceptSignal(signal, options);
      if (accepted.kind === "connected") {
        return { kind: "connected", peer: this.peerOf(accepted.nodeId) };
      }
      const { from, label } = accepted;
      return {
        kind: "answer",
        ...(from && { from }),
        ...(label !== undefined && { label }),
        signal: accepted.signal,
        peer: this.settlement(port, accepted.sessionId, early),
      };
    } finally {
      watch.unsubscribe();
    }
  }

  private signalPort(): SignalPort {
    const { port } = this;
    if (!port.createOffer || !port.acceptSignal || !port.cancelOffer || !port.onSessionSettled) {
      throw new PlexusStateError("This node does not carry application signals");
    }
    return port as MeshPort & SignalPort;
  }

  /**
   * Le pair au bout de la session, quand son lien s'ouvre ; l'échec, sinon. `early` : les fins de
   * session déjà observées.
   */
  private settlement(
    port: SignalPort,
    sessionId: string,
    early: readonly SessionSettled[] = [],
  ): Promise<Peer> {
    const peer = new Promise<Peer>((resolve, reject) => {
      let subscription: SubscriptionInterface | undefined;
      const settle = (settled: SessionSettled) => {
        if (settled.sessionId !== sessionId) return;
        subscription?.unsubscribe();
        if (settled.reason === undefined && settled.nodeId !== undefined) {
          resolve(this.peerOf(settled.nodeId));
        } else {
          reject(new PlexusStateError(settled.reason ?? "Session ended"));
        }
      };
      if (early.some(({ sessionId: ended }) => ended === sessionId)) early.forEach(settle);
      else subscription = port.onSessionSettled.subscribe(settle);
    });
    // Une offre annulée sans que personne n'attende `peer` ne doit pas lever d'alerte.
    peer.catch(() => {});
    return peer;
  }

  private peerOf(nodeId: string): Peer {
    return this.directory.peerFor(nodeId, this.port.nodes.getValue()[nodeId]?.userId, 1);
  }

  /** Oublie un utilisateur du carnet (`seen`), ou tout le carnet sans argument. */
  async forget(userId?: string): Promise<void> {
    this.seenBook.forget(userId);
    this.shareTrust();
    await this.seenSync?.forgotten();
  }

  /**
   * La liste de l'application a changé : `rate.for` est rappelé pour `userId`, ou pour tous, et
   * les voisins directs concernés reçoivent leurs nouvelles limites. Entre onglets, l'appel passe
   * par le gateway, qui porte le nœud.
   */
  async refreshRates(userId?: string): Promise<void> {
    await this.port.refreshRates?.(userId);
  }

  /** Quitte le maillage et libère les abonnements. */
  async close(): Promise<void> {
    for (const subscription of this.subscriptions) subscription.unsubscribe();
    for (const { subscription } of [...this.handlers.values()]) subscription.unsubscribe();
    await this.port.leave();
    await this.seenSync?.close();
    this.messages$.complete();
    this.directory.dispose();
  }

  /** Rend au nœud les utilisateurs de confiance du carnet rangé, quand la liste change. */
  private shareTrust(): void {
    if (!this.seenSync) return;
    const trusted = this.seenBook.trusted().sort();
    const key = trusted.join(",");
    if (key === this.sharedTrust) return;
    this.sharedTrust = key;
    this.port.setKnownUsers?.(trusted);
  }

  private sender(stamps: Stamps, userId: string | undefined, route: MessageRoute): Peer {
    return this.directory.peerFor(stamps.from, userId, route.path.length + 1);
  }
}
