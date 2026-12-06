import { Observable, ObservableValue, type SubscriptionInterface } from "@efficimo/observable";
import { PlexusStateError } from "../errors.js";
import type { PlexusIdentity } from "../identity/PlexusIdentity.js";
import type { IdentityStoreMode } from "../identity/stores/detect.js";
import type { ReadonlyObservable, ReadonlyObservableValue } from "../observable.js";
import { Plexus } from "../Plexus.js";
import { checkTypeRate, type TypeRate } from "../rate/limits.js";
import type { TabLink, TabRole } from "../tabs/protocol.js";
import type { Capacity, DropReason, MessageRoute, PlexusEnvelope, Stamps } from "../types.js";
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
interface HandlerChecks {
  parse?(message: Message): Promise<Message>;
  check?(response: unknown): Promise<unknown>;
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
  private readonly handlers = new Map<
    string,
    { handler: RequestHandler; subscription: Subscription; checks: HandlerChecks; rate?: TypeRate }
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
        const entry = this.handlers.get(stamps.type);
        if (!entry) {
          fail({ error: NO_HANDLER, type: stamps.type });
          return;
        }
        const { handler, subscription, checks } = entry;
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
              subscription.fail({ kind: "invalid", message: received, issues: error.issues });
            } else {
              fail(errorPayload(error));
            }
            return;
          }
          const crossed = crossedError(message);
          if (crossed) subscription.fail(crossed);
          try {
            const response = await handler(message);
            // La réponse du handler est validée avant de partir : son bug, attrapé ici.
            reply(checks.check ? await checks.check(response) : response);
          } catch (error) {
            fail(errorPayload(error));
            subscription.fail({ kind: "handler", message, error });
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
   * Répond aux requêtes de type `type`. Un seul handler par type ; une requête sans handler
   * échoue aussitôt côté appelant (`PlexusRemoteError`, `{ error: "NO_HANDLER" }`). Entre
   * onglets d'un navigateur, la requête va au plus ancien onglet qui traite ce type.
   */
  handle<T = unknown, R = unknown>(
    type: string,
    handler: RequestHandler<T, R>,
    options: HandleOptions = {},
  ): MessageSubscription<Message<T>> {
    return this.register(type, handler as RequestHandler, options) as MessageSubscription<
      Message<T>
    >;
  }

  /**
   * `handle`, avec les contrôles d'un canal : un corps refusé fait échouer la requête (`INVALID`)
   * et arrive dans `.catch` (`invalid`) ; une réponse refusée, dans `.catch` (`handler`).
   * @internal
   */
  register(
    type: string,
    handler: RequestHandler,
    options: HandleOptions,
    checks: HandlerChecks = {},
  ): MessageSubscription {
    if (type.startsWith(RESERVED_PREFIX)) {
      throw new PlexusStateError(`"${RESERVED_PREFIX}" types are reserved`);
    }
    if (this.handlers.has(type)) {
      throw new PlexusStateError(`A handler is already registered for "${type}"`);
    }
    if (options.rate) checkTypeRate(type, options.rate);
    const declaration = {
      exclusive: options.exclusive ?? false,
      ...(options.rate && { rate: { ...options.rate } }),
    };
    const declared = this.tabs?.register(type, declaration);
    const subscription: Subscription = new Subscription(
      {},
      () => {
        if (this.handlers.get(type)?.subscription !== subscription) return;
        this.handlers.delete(type);
        declared?.unsubscribe();
        if (!this.tabs && declaration.rate) this.publishRates();
      },
      (context, error) => this.errors$.next({ context, error }),
    );
    this.handlers.set(type, { handler, subscription, checks, rate: declaration.rate });
    if (!this.tabs && declaration.rate) this.publishRates();
    return subscription;
  }

  /** Sans onglets, le nœud est ici : ses limites par type suivent les handlers de ce `Mesh`. */
  private publishRates(): void {
    const rates: Record<string, TypeRate> = {};
    for (const [type, { rate }] of this.handlers) if (rate) rates[type] = rate;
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
