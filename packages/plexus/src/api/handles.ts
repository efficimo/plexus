import { Observable, ObservableValue, type SubscriptionInterface } from "@efficimo/observable";
import { PlexusStateError } from "../errors.js";
import { exportIdentityBackup, type IdentityBackup } from "../identity/backup.js";
import type { PlexusIdentity } from "../identity/PlexusIdentity.js";
import { signProfile, type UserMetadata } from "../identity/user.js";
import type { ReadonlyObservable, ReadonlyObservableValue } from "../observable.js";
import type { Plexus } from "../Plexus.js";
import type { MessageRoute, NodeEntry, PeerState, UserEntry } from "../types.js";

/** État d'un pair : celui de `NodeEntry`, plus `gone` une fois sorti du maillage. */
export type PeerStatus = PeerState | "gone";

/** Message reçu, tel que le voit l'application. */
export interface Message<T = unknown> {
  from: Peer;
  type: string;
  body: T;
  /** Chemin vérifié : relais traversés, nœuds à éviter demandés et ceux traversés quand même. */
  route: MessageRoute;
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
  /** Tout ce que ce pair m'envoie (hors requêtes, voir `Mesh.handle`). */
  readonly messages: ReadonlyObservable<Message>;
  send(type: string, body?: unknown, options?: SendOptions): Promise<void>;
  request<T = unknown>(type: string, body?: unknown, options?: RequestOptions): Promise<T>;
}

/** Un utilisateur et ses appareils. */
export interface User {
  readonly userId: string;
  readonly profile: ReadonlyObservableValue<UserMetadata>;
  /** Ses nœuds joignables (ce nœud exclu). */
  readonly nodes: ReadonlyObservableValue<Peer[]>;
  /** Écrit à tous ses nœuds joignables. */
  send(type: string, body?: unknown, options?: SendOptions): Promise<void>;
  /**
   * Interroge tous ses nœuds joignables : la première réponse gagne, les suivantes sont
   * ignorées. Rejette si tous échouent (`AggregateError`), ou s'il n'a aucun nœud joignable
   * (`PlexusStateError`).
   */
  request<T = unknown>(type: string, body?: unknown, options?: RequestOptions): Promise<T>;
}

/** L'utilisateur local : ce que seul le détenteur de la clé utilisateur peut faire. */
export interface MyUser extends User {
  /** Cet appareil détient-il la clé utilisateur ? */
  readonly holdsKey: boolean;
  /** Signe un nouveau profil et le publie. */
  setProfile(metadata: UserMetadata): Promise<void>;
  /** Sauvegarde de la clé utilisateur, chiffrée par phrase de passe (clé exportable seulement). */
  exportBackup(passphrase: string): Promise<IdentityBackup>;
}

/** Ce nœud. */
export interface Me extends MeshNode {
  readonly user: MyUser;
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
  readonly messages$ = new Observable<Message>();
  readonly messages: ReadonlyObservable<Message> = this.messages$;
  userId: string;

  constructor(
    readonly nodeId: string,
    userId: string,
    state: PeerStatus,
    distance: number,
    private readonly directory: Directory,
  ) {
    this.userId = userId;
    this.state = new ObservableValue<PeerStatus>(state);
    this.distance = new ObservableValue(distance);
  }

  get user(): User {
    return this.directory.userFor(this.userId);
  }

  update(entry: NodeEntry): void {
    this.userId = entry.userId;
    setIfChanged(this.state, entry.state);
    setIfChanged(this.distance, entry.distance);
  }

  send(type: string, body?: unknown, options: SendOptions = {}): Promise<void> {
    return this.directory.plexus.send({
      to: this.nodeId,
      type,
      body,
      avoid: options.avoid ?? this.directory.defaults.avoid,
      dedupId: options.dedupId,
    });
  }

  request<T = unknown>(type: string, body?: unknown, options: RequestOptions = {}): Promise<T> {
    return this.directory.plexus.request<T>({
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
  ) {
    this.profile$ = new ObservableValue(metadata);
    this.profile = this.profile$;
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
    private readonly plexus: Plexus,
    private readonly identity?: PlexusIdentity,
  ) {
    super(userId, metadata);
  }

  get holdsKey(): boolean {
    return this.identity !== undefined;
  }

  async setProfile(metadata: UserMetadata): Promise<void> {
    const identity = this.requireKey();
    const profile = await signProfile(identity, metadata);
    await this.plexus.updateProfile(profile);
    setIfChanged(this.profile$, profile.metadata);
  }

  async exportBackup(passphrase: string): Promise<IdentityBackup> {
    return exportIdentityBackup(this.requireKey(), passphrase);
  }

  private requireKey(): PlexusIdentity {
    if (!this.identity) throw new PlexusStateError("This device does not hold the user key");
    return this.identity;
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
    readonly plexus: Plexus,
    readonly defaults: HandleDefaults,
    userIdentity?: PlexusIdentity,
  ) {
    this.myUser = new MyUserHandle(
      plexus.userId,
      plexus.user.profile.metadata,
      plexus,
      userIdentity,
    );
    this.me = { nodeId: plexus.nodeId, user: this.myUser };
    this.subscriptions = [
      plexus.nodes.subscribe(() => this.reconcile()),
      plexus.users.subscribe(() => this.reconcile()),
    ];
  }

  userFor(userId: string): UserHandle {
    if (userId === this.myUser.userId) return this.myUser;
    let handle = this.userHandles.get(userId);
    if (!handle) {
      handle = new UserHandle(userId, {});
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
    for (const handle of this.peerHandles.values()) setIfChanged(handle.state, "gone");
    this.peerHandles.clear();
    this.peers$.next([]);
  }

  private reconcile(): void {
    const entries = this.plexus.nodes.getValue();
    for (const [nodeId, handle] of this.peerHandles) {
      if (entries[nodeId]) continue;
      setIfChanged(handle.state, "gone");
      this.peerHandles.delete(nodeId);
    }
    const peers: PeerHandle[] = [];
    for (const entry of Object.values(entries).sort((a, b) => a.nodeId.localeCompare(b.nodeId))) {
      const handle = this.peerFor(entry.nodeId, entry.userId, entry.distance);
      handle.update(entry);
      peers.push(handle);
    }
    if (!sameIds(this.peers$.getValue(), peers)) this.peers$.next(peers);

    const known: Record<string, UserEntry> = this.plexus.users.getValue();
    const nodesOf = (entry?: UserEntry): Peer[] =>
      (entry?.nodeIds ?? []).flatMap((id) => this.peerHandles.get(id) ?? []);
    // Le profil de mon utilisateur : le plus récent adopté par ce nœud.
    this.myUser.update(this.plexus.user.profile.metadata, nodesOf(known[this.myUser.userId]));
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
