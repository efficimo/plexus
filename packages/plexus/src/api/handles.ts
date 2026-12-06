import { ObservableValue, type SubscriptionInterface } from "@efficimo/observable";
import { PlexusStateError } from "../errors.js";
import { exportIdentityBackup, type IdentityBackup } from "../identity/backup.js";
import type { UserMetadata } from "../identity/user.js";
import type { ReadonlyObservableValue } from "../observable.js";
import type { TabRole } from "../tabs/protocol.js";
import type { MessageRoute, NodeEntry, PeerState, UserEntry } from "../types.js";
import {
  type ChannelContract,
  type ChannelDefaults,
  type PeerChannel,
  PinnedChannel,
  subscribeShaped,
  type UserChannel,
} from "./channel.js";
import {
  type DeviceInvite,
  DeviceRequest,
  type InviteOptions,
  type KeyHolder,
  parseRelayedInvite,
  parseRelayedProfile,
} from "./devices.js";
import type { Registration } from "./Mesh.js";
import type { MeshPort } from "./port.js";
import {
  MessageFeed,
  type MessageObserver,
  type MessageSubscription,
  type Report,
} from "./stream.js";

/** État d'un pair : celui de `NodeEntry`, plus `gone` une fois sorti du maillage. */
export type PeerStatus = PeerState | "gone";

/** Ce qu'a tout message reçu : son corps et son chemin. */
export interface Received<T = unknown> {
  body: T;
  /** Chemin vérifié : relais traversés, nœuds à éviter demandés et ceux traversés quand même. */
  route: MessageRoute;
}

/** Message reçu sur `mesh` ou d'un utilisateur : rien n'est fixé, sauf l'utilisateur. */
export interface Message<T = unknown> extends Received<T> {
  from: Peer;
  type: string;
}

/** Message reçu d'un pair (`peer.subscribe`) : le nœud est fixé, `from` disparaît. */
export interface PeerMessage<T = unknown> extends Received<T> {
  type: string;
}

/** Message reçu sur un canal (`mesh.channel`, `user.channel`) : le type est fixé. */
export interface ChannelMessage<T = unknown> extends Received<T> {
  from: Peer;
}

export interface SendOptions {
  /** Nœuds à ne pas traverser (32 au plus). Défaut : `avoid` de `connect`. */
  avoid?: string[];
  /**
   * Identifiant logique de l'envoi. Ses copies (même `dedupId`, même type, même utilisateur
   * émetteur : plusieurs de mes nœuds qui réagissent au même événement, un renvoi…) ne sont
   * livrées qu'une fois à chaque destinataire pendant `timing.replayWindowMs` ; une requête
   * copiée reçoit la réponse de la première, sans que le handler soit rappelé.
   */
  dedupId?: string;
}

export interface RequestOptions extends SendOptions {
  /** Délai d'attente de la réponse (défaut : `timing.requestTimeoutMs`, 10 s). */
  timeout?: number;
}

/** Ce qu'ont en commun tous les nœuds, distants ou non. (`Node` est déjà un type du DOM.) */
export interface MeshNode {
  readonly nodeId: string;
  readonly user: User;
}

/** Un nœud distant : on peut lui écrire. */
export interface Peer extends MeshNode {
  readonly state: ReadonlyObservableValue<PeerStatus>;
  /** Nombre de sauts jusqu'au nœud (1 = pair direct). */
  readonly distance: ReadonlyObservableValue<number>;
  /**
   * Tout ce que ce pair m'envoie (hors requêtes, voir `Mesh.handle`). `.catch` reçoit ses messages
   * passés par un nœud à éviter (`crossed`) ; `.finally`, son départ du maillage (`gone`).
   */
  subscribe(next: (message: PeerMessage) => void): MessageSubscription<PeerMessage>;
  subscribe(observer: MessageObserver<PeerMessage>): MessageSubscription<PeerMessage>;
  /** Le canal d'un contrat avec ce pair : nœud et type fixés. */
  channel<M, Q, R>(
    contract: ChannelContract<M, Q, R>,
    defaults?: ChannelDefaults,
  ): PeerChannel<M, Q, R>;
  send(type: string, body?: unknown, options?: SendOptions): Promise<void>;
  request<T = unknown>(type: string, body?: unknown, options?: RequestOptions): Promise<T>;
  /**
   * Répond aux requêtes `type` de ce nœud seulement : passe avant `user.handle` et `mesh.handle`.
   * Un seul par type et par nœud. Il reste lié au nœud, même s'il quitte le maillage et revient ;
   * `.finally` : `unsubscribe` ou la fermeture du maillage.
   */
  handle<T = unknown, R = unknown>(
    type: string,
    handler: (request: PeerMessage<T>) => R | Promise<R>,
  ): MessageSubscription<PeerMessage<T>>;
}

/** Un utilisateur et ses appareils. */
export interface User {
  readonly userId: string;
  readonly profile: ReadonlyObservableValue<UserMetadata>;
  /** Ses nœuds joignables (ce nœud exclu). */
  readonly nodes: ReadonlyObservableValue<Peer[]>;
  /**
   * Ce qu'envoie n'importe lequel de ses nœuds, y compris ceux qui le rejoignent ensuite ; `from`
   * dit lequel. `.finally` : la fermeture du maillage.
   */
  subscribe(next: (message: Message) => void): MessageSubscription;
  subscribe(observer: MessageObserver): MessageSubscription;
  /** Le canal d'un contrat avec cet utilisateur : chacun de ses nœuds, type fixé. */
  channel<M, Q, R>(
    contract: ChannelContract<M, Q, R>,
    defaults?: ChannelDefaults,
  ): UserChannel<M, Q, R>;
  /** Écrit à tous ses nœuds joignables. */
  send(type: string, body?: unknown, options?: SendOptions): Promise<void>;
  /**
   * Interroge tous ses nœuds joignables : la première réponse gagne, les suivantes sont
   * ignorées. Rejette si tous échouent (`AggregateError`), ou s'il n'a aucun nœud joignable
   * (`PlexusStateError`).
   */
  request<T = unknown>(type: string, body?: unknown, options?: RequestOptions): Promise<T>;
  /**
   * Répond aux requêtes `type` de chacun de ses nœuds, y compris ceux qui le rejoignent ensuite :
   * passe avant `mesh.handle`, après `peer.handle`. Un seul par type et par utilisateur.
   */
  handle<T = unknown, R = unknown>(
    type: string,
    handler: (request: Message<T>) => R | Promise<R>,
  ): MessageSubscription<Message<T>>;
}

/** Enregistre un handler auprès du `Mesh` (`Mesh.register`, sans options de type). */
export type Register = (
  type: string,
  handler: (message: never) => unknown,
  registration: Registration,
) => MessageSubscription<unknown>;

/** L'utilisateur local : ce que seul le détenteur de la clé utilisateur peut faire. */
export interface MyUser extends User {
  /** Cet appareil détient-il la clé utilisateur ? Faux sur un appareil invité. */
  readonly holdsKey: boolean;
  /**
   * Signe un nouveau profil et le publie. Sans la clé, la signature est demandée à un de mes
   * appareils qui la détient (`PlexusStateError` si aucun n'est joignable).
   */
  setProfile(metadata: UserMetadata): Promise<void>;
  /**
   * Invite un nouvel appareil à rejoindre cet utilisateur : `Plexus.connect(lobby, { invite })`
   * sur l'appareil, avec `token`. Usage unique. Sans la clé, l'invitation est créée par un de mes
   * appareils qui la détient (sans `confirm`).
   */
  inviteDevice(options?: InviteOptions): Promise<DeviceInvite>;
  /** Sauvegarde de la clé utilisateur, chiffrée par phrase de passe (clé exportable seulement). */
  exportBackup(passphrase: string): Promise<IdentityBackup>;
}

/** Ce nœud. */
export interface Me extends MeshNode {
  readonly user: MyUser;
  /**
   * `gateway` si cet onglet porte le nœud du navigateur, `satellite` s'il passe par l'onglet qui
   * le porte. Toujours `gateway` hors navigateur ou avec `tabs: "independent"`.
   */
  readonly role: ReadonlyObservableValue<TabRole>;
}

/** Options d'envoi par défaut, partagées par toutes les poignées d'un `Mesh`. */
export interface HandleDefaults {
  avoid: string[];
}

/** N'émet que si la valeur change (comparaison par JSON : petites valeurs seulement). */
function setIfChanged<T>(observable: ObservableValue<T>, value: T): boolean {
  if (JSON.stringify(observable.getValue()) === JSON.stringify(value)) return false;
  observable.next(value);
  return true;
}

function sameIds(a: { nodeId: string }[], b: { nodeId: string }[]): boolean {
  return a.length === b.length && a.every((item, i) => item.nodeId === b[i].nodeId);
}

export class PeerHandle implements Peer {
  readonly state: ObservableValue<PeerStatus>;
  readonly distance: ObservableValue<number>;
  readonly messages$: MessageFeed;
  userId: string;

  constructor(
    readonly nodeId: string,
    userId: string,
    state: PeerStatus,
    distance: number,
    private readonly directory: Directory,
  ) {
    this.userId = userId;
    this.messages$ = new MessageFeed(directory.report);
    this.state = new ObservableValue<PeerStatus>(state);
    this.distance = new ObservableValue(distance);
  }

  get user(): User {
    return this.directory.userFor(this.userId);
  }

  subscribe(next: (message: PeerMessage) => void): MessageSubscription<PeerMessage>;
  subscribe(observer: MessageObserver<PeerMessage>): MessageSubscription<PeerMessage>;
  subscribe(
    arg: ((message: PeerMessage) => void) | MessageObserver<PeerMessage>,
  ): MessageSubscription<PeerMessage> {
    return subscribeShaped(this.target(peerShape), this.directory.report, arg);
  }

  channel<M, Q, R>(
    contract: ChannelContract<M, Q, R>,
    defaults: ChannelDefaults = {},
  ): PeerChannel<M, Q, R> {
    return new PinnedChannel(
      {
        ...this.target(peerChannelShape),
        send: this.send.bind(this),
        request: this.request.bind(this),
        handle: (type, handler, registration) =>
          this.directory.register(type, handler, { ...registration, scope: this.scope }),
      },
      contract as ChannelContract<unknown, unknown, unknown>,
      defaults,
      this.directory.report,
    ) as unknown as PeerChannel<M, Q, R>;
  }

  handle<T = unknown, R = unknown>(
    type: string,
    handler: (request: PeerMessage<T>) => R | Promise<R>,
  ): MessageSubscription<PeerMessage<T>> {
    return this.directory.register(type, handler, {
      scope: this.scope,
      shape: peerShape,
    }) as MessageSubscription<PeerMessage<T>>;
  }

  private get scope() {
    return { node: this.nodeId };
  }

  private target(shape: (message: Message) => unknown) {
    return { source: (observer: MessageObserver) => this.messages$.subscribe(observer), shape };
  }

  update(entry: NodeEntry): void {
    this.userId = entry.userId;
    setIfChanged(this.state, entry.state);
    setIfChanged(this.distance, entry.distance);
  }

  send(type: string, body?: unknown, options: SendOptions = {}): Promise<void> {
    return this.directory.port.send({
      to: this.nodeId,
      type,
      body,
      avoid: options.avoid ?? this.directory.defaults.avoid,
      dedupId: options.dedupId,
    });
  }

  request<T = unknown>(type: string, body?: unknown, options: RequestOptions = {}): Promise<T> {
    return this.directory.port.request<T>({
      to: this.nodeId,
      type,
      body,
      timeout: options.timeout,
      avoid: options.avoid ?? this.directory.defaults.avoid,
      dedupId: options.dedupId,
    });
  }
}

export class UserHandle implements User {
  readonly profile$: ObservableValue<UserMetadata>;
  readonly profile: ReadonlyObservableValue<UserMetadata>;
  readonly nodes$ = new ObservableValue<Peer[]>([]);
  readonly nodes: ReadonlyObservableValue<Peer[]> = this.nodes$;

  constructor(
    readonly userId: string,
    metadata: UserMetadata,
    private readonly directory: Directory,
  ) {
    this.profile$ = new ObservableValue(metadata);
    this.profile = this.profile$;
  }

  subscribe(next: (message: Message) => void): MessageSubscription;
  subscribe(observer: MessageObserver): MessageSubscription;
  subscribe(arg: ((message: Message) => void) | MessageObserver): MessageSubscription {
    return subscribeShaped(
      this.target((message) => message),
      this.directory.report,
      arg,
    );
  }

  channel<M, Q, R>(
    contract: ChannelContract<M, Q, R>,
    defaults: ChannelDefaults = {},
  ): UserChannel<M, Q, R> {
    return new PinnedChannel(
      {
        ...this.target(channelShape),
        send: this.send.bind(this),
        request: this.request.bind(this),
        handle: (type, handler, registration) =>
          this.directory.register(type, handler, { ...registration, scope: this.scope }),
      },
      contract as ChannelContract<unknown, unknown, unknown>,
      defaults,
      this.directory.report,
    ) as unknown as UserChannel<M, Q, R>;
  }

  handle<T = unknown, R = unknown>(
    type: string,
    handler: (request: Message<T>) => R | Promise<R>,
  ): MessageSubscription<Message<T>> {
    return this.directory.register(type, handler, { scope: this.scope }) as MessageSubscription<
      Message<T>
    >;
  }

  private get scope() {
    return { user: this.userId };
  }

  /** Les messages de `mesh` dont l'émetteur est l'un de ses nœuds, présents ou à venir. */
  private target(shape: (message: Message) => unknown) {
    return {
      source: (observer: MessageObserver) =>
        subscribeShaped<Message>(
          {
            source: (upstream) => this.directory.feed.subscribe(upstream),
            shape: (message) => message,
          },
          this.directory.report,
          {
            next: (message) => {
              if (message.from.user.userId === this.userId) observer.next?.(message);
            },
            error: (error) => {
              if (error.kind !== "dropped" && error.message.from.user.userId === this.userId) {
                observer.error?.(error);
              }
            },
            complete: () => observer.complete?.(),
          },
        ),
      shape,
    };
  }

  update(metadata: UserMetadata, nodes: Peer[]): void {
    setIfChanged(this.profile$, metadata);
    if (!sameIds(this.nodes$.getValue(), nodes)) this.nodes$.next(nodes);
  }

  async send(type: string, body?: unknown, options?: SendOptions): Promise<void> {
    await Promise.all(this.nodes$.getValue().map((peer) => peer.send(type, body, options)));
  }

  request<T = unknown>(type: string, body?: unknown, options?: RequestOptions): Promise<T> {
    const nodes = this.nodes$.getValue();
    if (nodes.length === 0)
      return Promise.reject(new PlexusStateError(`User ${this.userId} has no reachable node`));
    return Promise.any(nodes.map((peer) => peer.request<T>(type, body, options)));
  }
}

export class MyUserHandle extends UserHandle implements MyUser {
  constructor(
    userId: string,
    metadata: UserMetadata,
    directory: Directory,
    private readonly port: MeshPort,
    private readonly keyHolder?: KeyHolder,
  ) {
    super(userId, metadata, directory);
    keyHolder?.profiles.subscribe((profile) => setIfChanged(this.profile$, profile.metadata));
  }

  get holdsKey(): boolean {
    return this.keyHolder !== undefined;
  }

  async setProfile(metadata: UserMetadata): Promise<void> {
    const profile = this.keyHolder
      ? await this.keyHolder.setProfile(metadata)
      : await parseRelayedProfile(await this.relay(DeviceRequest.profile, { metadata }));
    // Relayé : le profil arrive aussi par le maillage, mais on l'adopte sans attendre.
    if (!this.keyHolder && profile.issuedAt > this.port.user.profile.issuedAt) {
      await this.port.updateProfile(profile);
    }
    setIfChanged(this.profile$, profile.metadata);
  }

  async inviteDevice(options: InviteOptions = {}): Promise<DeviceInvite> {
    if (this.keyHolder) return this.keyHolder.createInvite(options);
    if (options.confirm) {
      throw new PlexusStateError("confirm needs the user key on this device");
    }
    return parseRelayedInvite(
      await this.relay(DeviceRequest.createInvite, { ttlMs: options.ttlMs }),
    );
  }

  async exportBackup(passphrase: string): Promise<IdentityBackup> {
    if (!this.keyHolder) throw new PlexusStateError("This device does not hold the user key");
    return exportIdentityBackup(this.keyHolder.identity, passphrase);
  }

  /** Requête à mes autres nœuds : la réponse du premier qui détient la clé l'emporte. */
  private async relay(type: string, body: unknown): Promise<unknown> {
    const nodes = this.nodes$.getValue();
    try {
      if (nodes.length === 0) throw new Error("no other node of this user is reachable");
      return await Promise.any(nodes.map((peer) => peer.request(type, body)));
    } catch (cause) {
      throw new PlexusStateError("No reachable device holds the user key", { cause });
    }
  }
}

/**
 * Poignées stables du maillage : un même nœud (ou utilisateur) garde le même objet tant qu'il est
 * connu. Les listes ne sont réémises qu'aux arrivées et départs ; le reste passe par les
 * observables de chaque poignée.
 */
export class Directory {
  readonly peers$ = new ObservableValue<Peer[]>([]);
  readonly users$ = new ObservableValue<User[]>([]);
  readonly me: Me;
  private readonly peerHandles = new Map<string, PeerHandle>();
  private readonly userHandles = new Map<string, UserHandle>();
  private readonly myUser: MyUserHandle;
  private readonly subscriptions: SubscriptionInterface[];

  constructor(
    readonly port: MeshPort,
    readonly defaults: HandleDefaults,
    role: ReadonlyObservableValue<TabRole>,
    keyHolder?: KeyHolder,
    /** Où signaler l'exception d'un abonné. */
    readonly report: Report = () => undefined,
    /** Tous les messages reçus (`mesh.subscribe`) : la source des portées d'un utilisateur. */
    readonly feed: MessageFeed = new MessageFeed(report),
    /** Où enregistrer les handlers d'un pair ou d'un utilisateur. */
    readonly register: Register = () => {
      throw new PlexusStateError("This directory cannot register handlers");
    },
  ) {
    this.myUser = new MyUserHandle(port.userId, port.user.profile.metadata, this, port, keyHolder);
    this.me = { nodeId: port.nodeId, user: this.myUser, role };
    this.subscriptions = [
      port.nodes.subscribe(() => this.reconcile()),
      port.users.subscribe(() => this.reconcile()),
    ];
  }

  userFor(userId: string): UserHandle {
    if (userId === this.myUser.userId) return this.myUser;
    let handle = this.userHandles.get(userId);
    if (!handle) {
      handle = new UserHandle(userId, {}, this);
      this.userHandles.set(userId, handle);
    }
    return handle;
  }

  /**
   * Poignée du nœud `nodeId`. Un émetteur pas encore annoncé (message relayé arrivé avant sa
   * route) reçoit une poignée détachée, rattachée à la liste dès que sa route apparaît.
   */
  peerFor(nodeId: string, userId = "", distance = 1): PeerHandle {
    let handle = this.peerHandles.get(nodeId);
    if (!handle) {
      handle = new PeerHandle(nodeId, userId, "routed", distance, this);
      this.peerHandles.set(nodeId, handle);
    }
    return handle;
  }

  dispose(): void {
    for (const subscription of this.subscriptions) subscription.unsubscribe();
    for (const handle of this.peerHandles.values()) {
      setIfChanged(handle.state, "gone");
      handle.messages$.complete();
    }
    this.peerHandles.clear();
    this.peers$.next([]);
  }

  private reconcile(): void {
    const entries = this.port.nodes.getValue();
    for (const [nodeId, handle] of this.peerHandles) {
      if (entries[nodeId]) continue;
      setIfChanged(handle.state, "gone");
      this.peerHandles.delete(nodeId);
      handle.messages$.complete();
    }
    const peers: PeerHandle[] = [];
    for (const entry of Object.values(entries).sort((a, b) => a.nodeId.localeCompare(b.nodeId))) {
      const handle = this.peerFor(entry.nodeId, entry.userId, entry.distance);
      handle.update(entry);
      peers.push(handle);
    }
    if (!sameIds(this.peers$.getValue(), peers)) this.peers$.next(peers);

    const known: Record<string, UserEntry> = this.port.users.getValue();
    const nodesOf = (entry?: UserEntry): Peer[] =>
      (entry?.nodeIds ?? []).flatMap((id) => this.peerHandles.get(id) ?? []);
    // Le profil de mon utilisateur : le plus récent adopté par ce nœud.
    this.myUser.update(this.port.user.profile.metadata, nodesOf(known[this.myUser.userId]));
    const users: UserHandle[] = [this.myUser];
    for (const entry of Object.values(known).sort((a, b) => a.userId.localeCompare(b.userId))) {
      if (entry.userId === this.myUser.userId) continue;
      const handle = this.userFor(entry.userId);
      handle.update(entry.metadata, nodesOf(entry));
      users.push(handle);
    }
    for (const userId of this.userHandles.keys()) {
      if (!known[userId]) this.userHandles.delete(userId);
    }
    const ids = (list: User[]) => list.map((user) => user.userId).join("|");
    if (ids(this.users$.getValue()) !== ids(users)) this.users$.next(users);
  }
}

const peerShape = ({ type, body, route }: Message) => ({ type, body, route });
const peerChannelShape = ({ body, route }: Message) => ({ body, route });
const channelShape = ({ from, body, route }: Message) => ({ from, body, route });
