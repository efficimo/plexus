import { Observable, ObservableValue, type SubscriptionInterface } from "@efficimo/observable";
import { PlexusStateError } from "../errors.js";
import type { PlexusIdentity } from "../identity/PlexusIdentity.js";
import type { IdentityStoreMode } from "../identity/stores/detect.js";
import type { ReadonlyObservable, ReadonlyObservableValue } from "../observable.js";
import { Plexus } from "../Plexus.js";
import type { TabLink, TabRole } from "../tabs/protocol.js";
import type { Capacity, DropReason, MessageRoute, PlexusEnvelope, Stamps } from "../types.js";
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
import { type StandardSchema, validate } from "./schema.js";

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
  readonly me: Me;
  readonly messages: ReadonlyObservable<Message>;
  readonly diagnostics: Diagnostics;
  readonly storage: StorageModes;

  private readonly directory: Directory;
  private readonly messages$ = new Observable<Message>();
  private readonly errors$ = new Observable<{ context: string; error: unknown }>();
  private readonly handlers = new Map<string, RequestHandler>();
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
    this.directory = new Directory(port, { avoid: this.avoid }, role, this.keyHolder);
    this.peers = this.directory.peers$;
    this.users = this.directory.users$;
    this.me = this.directory.me;
    this.messages = this.messages$;
    this.diagnostics = {
      errors: this.errors$,
      dropped: port.onMessageDropped,
      routeViolations: port.onRouteViolation,
      capacity: port.capacity,
    };
    this.subscriptions = [
      port.onError.subscribe((error) => this.errors$.next(error)),
      port.onMessageReceived.subscribe(({ stamps, body, user, route }) => {
        const from = this.directory.peerFor(stamps.from, user?.userId, route.path.length + 1);
        const message = { from, type: stamps.type, body, route };
        from.messages$.next(message);
        this.messages$.next(message);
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
        const handler = this.handlers.get(stamps.type);
        if (!handler) {
          fail({ error: NO_HANDLER, type: stamps.type });
          return;
        }
        const from = this.sender(stamps, user?.userId, route);
        Promise.resolve()
          .then(() => handler({ from, type: stamps.type, body, route }))
          .then(reply, (error) => fail(errorPayload(error)));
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
  ): SubscriptionInterface {
    if (type.startsWith(RESERVED_PREFIX)) {
      throw new PlexusStateError(`"${RESERVED_PREFIX}" types are reserved`);
    }
    if (this.handlers.has(type)) {
      throw new PlexusStateError(`A handler is already registered for "${type}"`);
    }
    const declared = this.tabs?.register(type, { exclusive: options.exclusive ?? false });
    this.handlers.set(type, handler as RequestHandler);
    return {
      unsubscribe: () => {
        if (this.handlers.get(type) !== handler) return;
        this.handlers.delete(type);
        declared?.unsubscribe();
      },
    };
  }

  /** Vue typée sur un seul type de message, avec validation facultative du corps reçu. */
  channel<T = unknown>(name: string, schema?: StandardSchema<T>): Channel<T> {
    return new Channel(this, name, schema, (context, error) =>
      this.errors$.next({ context, error }),
    );
  }

  /** Quitte le maillage et libère les abonnements. */
  async close(): Promise<void> {
    for (const subscription of this.subscriptions) subscription.unsubscribe();
    this.handlers.clear();
    await this.port.leave();
    this.directory.dispose();
  }

  private sender(stamps: Stamps, userId: string | undefined, route: MessageRoute): Peer {
    return this.directory.peerFor(stamps.from, userId, route.path.length + 1);
  }
}

/**
 * Un type de message, avec son flux et ses méthodes. Sur le réseau, rien ne change : `stamps.type`
 * vaut `name`. Avec un schéma (Zod, Valibot… tout schéma « Standard Schema »), un corps reçu
 * invalide est écarté et signalé dans `diagnostics.errors`.
 */
export class Channel<T = unknown> {
  readonly messages: ReadonlyObservable<Message<T>>;

  constructor(
    private readonly mesh: Mesh,
    readonly name: string,
    private readonly schema: StandardSchema<T> | undefined,
    report: (context: string, error: unknown) => void,
  ) {
    this.messages = {
      subscribe: (subscriber) =>
        mesh.messages.subscribe((message) => {
          if (message.type !== name) return;
          void this.parse(message).then(
            (parsed) => subscriber(parsed),
            (error) => report(`channel ${name}`, error),
          );
        }),
    };
  }

  send(to: Recipient, body: T, options?: SendOptions): Promise<void> {
    return this.mesh.send(to, this.name, body, options);
  }

  broadcast(body: T, options?: SendOptions): Promise<number> {
    return this.mesh.broadcast(this.name, body, options);
  }

  request<R = unknown>(to: Recipient, body: T, options?: RequestOptions): Promise<R> {
    return this.mesh.request<R>(to, this.name, body, options);
  }

  /** Répond aux requêtes de ce canal ; un corps invalide fait échouer la requête. */
  handle<R = unknown>(
    handler: RequestHandler<T, R>,
    options?: HandleOptions,
  ): SubscriptionInterface {
    return this.mesh.handle(
      this.name,
      async (request) => handler(await this.parse(request)),
      options,
    );
  }

  private async parse(message: Message): Promise<Message<T>> {
    if (!this.schema) return message as Message<T>;
    return { ...message, body: await validate(this.schema, message.body) };
  }
}
