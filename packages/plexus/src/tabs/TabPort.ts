import { DeferredPromise } from "@efficimo/deferred-promise";
import { Observable, ObservableValue, type SubscriptionInterface } from "@efficimo/observable";
import type { MeshPort } from "../api/port.js";
import { PlexusStateError } from "../errors.js";
import type { PlexusUser } from "../identity/user.js";
import type { Plexus } from "../Plexus.js";
import type {
  AcceptedSignal,
  AcceptSignalOptions,
  Capacity,
  CreatedOffer,
  CreateOfferOptions,
  NodeEntry,
  SessionSettled,
  UserEntry,
} from "../types.js";
import type { HandlerDeclaration, TabLink, TabRole } from "./protocol.js";

type Payload<K extends keyof MeshPort> = MeshPort[K] extends {
  subscribe(subscriber: (value: infer V) => void): unknown;
}
  ? V
  : never;

/** Ce qu'un onglet obtient en rejoignant le nœud du navigateur, comme gateway ou satellite. */
export interface TabAttachment {
  role: TabRole;
  port: MeshPort;
  link: TabLink;
  /** Le `Plexus` du nœud, si cet onglet le porte. */
  plexus?: Plexus;
}

/**
 * Rejoint le nœud du navigateur : le porte si aucun onglet ne le fait, sinon passe par celui qui
 * le porte. `lost` est appelé si cet onglet-là disparaît.
 */
export type TabJoin = (lost: () => void) => Promise<TabAttachment>;

const RETRY_DELAY_MS = 500;

/** Cet onglet ne peut pas reprendre le nœud du navigateur : inutile de réessayer. */
export class TabTakeoverError extends PlexusStateError {}

/** `join`, en écartant un onglet porteur perdu avant même d'avoir été rejoint. */
async function joinOnce(
  join: TabJoin,
  lost: (attachment: TabAttachment) => void,
): Promise<TabAttachment> {
  let attachment: TabAttachment | undefined;
  let lostEarly = false;
  attachment = await join(() => {
    if (attachment) lost(attachment);
    else lostEarly = true;
  });
  if (lostEarly) {
    await attachment.port.leave();
    throw new PlexusStateError("The tab holding this browser's node left while this tab joined");
  }
  return attachment;
}

/**
 * Le nœud vu par la façade d'un onglet, stable quand le rôle de l'onglet change : si l'onglet qui
 * porte le nœud disparaît, celui-ci rejoint le nœud à nouveau — en le portant à son tour, ou par
 * l'onglet qui l'a repris. Les handlers et invitations de l'onglet suivent ; les opérations en
 * cours échouent (`PlexusStateError`), celles demandées pendant la reprise l'attendent.
 */
export class TabPort implements MeshPort {
  readonly nodeId: string;
  readonly nodes: ObservableValue<Record<string, NodeEntry>>;
  readonly users: ObservableValue<Record<string, UserEntry>>;
  readonly capacity: ObservableValue<Capacity>;
  readonly onMessageReceived = new Observable<Payload<"onMessageReceived">>();
  readonly onRequest = new Observable<Payload<"onRequest">>();
  readonly onResponse = new Observable<Payload<"onResponse">>();
  readonly onRouteViolation = new Observable<Payload<"onRouteViolation">>();
  readonly onMessageDropped = new Observable<Payload<"onMessageDropped">>();
  readonly onError = new Observable<Payload<"onError">>();
  readonly onSessionSettled = new Observable<SessionSettled>();
  readonly link: TabLink;

  private readonly role$: ObservableValue<TabRole>;
  private current?: TabAttachment;
  private lastUser: PlexusUser;
  private subscriptions: SubscriptionInterface[] = [];
  private readonly handlers = new Map<
    string,
    { declaration: HandlerDeclaration; subscription?: SubscriptionInterface }
  >();
  private readonly invites = new Map<string, number>();
  /** Utilisateurs de confiance du carnet, rendus à chaque nouveau gateway porté ici. */
  private knownUsers?: string[];
  /** Le prochain port, attendu par les opérations demandées pendant une reprise. */
  private next?: DeferredPromise<MeshPort>;
  private closed = false;
  private failure?: Error;

  /** Rejoint le nœud du navigateur une première fois. */
  static async open(join: TabJoin, release: () => void): Promise<TabPort> {
    let port: TabPort | undefined;
    const first = await joinOnce(join, (attachment) => port?.lost(attachment));
    port = new TabPort(first, join, release);
    return port;
  }

  private constructor(
    first: TabAttachment,
    private readonly rejoinNode: TabJoin,
    /** Rend le verrou de l'onglet, gardé tant qu'il vit. */
    private readonly release: () => void,
  ) {
    this.nodeId = first.port.nodeId;
    this.lastUser = first.port.user;
    this.nodes = new ObservableValue(first.port.nodes.getValue());
    this.users = new ObservableValue(first.port.users.getValue());
    this.capacity = new ObservableValue(first.port.capacity.getValue());
    this.role$ = new ObservableValue<TabRole>(first.role);
    this.link = {
      role: this.role$,
      register: (type, declaration) => this.register(type, declaration),
      claimInvite: (secret, expiresAt) => {
        this.invites.set(secret, expiresAt);
        this.current?.link.claimInvite(secret, expiresAt);
      },
    };
    this.attach(first);
  }

  get userId(): string {
    return this.user.certificate.userId;
  }

  get user(): PlexusUser {
    return this.current?.port.user ?? this.lastUser;
  }

  /** Le `Plexus` du nœud si cet onglet le porte. */
  get plexus(): Plexus | undefined {
    return this.current?.plexus;
  }

  async join(): Promise<void> {
    // Fait par `open`.
  }

  async leave(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    const current = this.detach();
    this.next?.reject(new PlexusStateError("The tab has left the mesh"));
    this.next = undefined;
    try {
      await current?.port.leave();
    } finally {
      this.release();
    }
  }

  async updateProfile(profile: Parameters<MeshPort["updateProfile"]>[0]): Promise<void> {
    await (await this.ready()).updateProfile(profile);
  }

  /**
   * Seul l'onglet qui porte le nœud les transmet : chaque onglet lit le même carnet rangé, et
   * celui qui reprend le nœud les rend à son tour.
   */
  setKnownUsers(userIds: string[]): void {
    this.knownUsers = userIds;
    this.current?.port.setKnownUsers?.(userIds);
  }

  async refreshRates(userId?: string): Promise<void> {
    await (await this.ready()).refreshRates?.(userId);
  }

  async send(options: Parameters<MeshPort["send"]>[0]): Promise<void> {
    await (await this.ready()).send(options);
  }

  /** Les offres vivent dans le nœud de l'onglet qui le porte : perdues s'il disparaît. */
  async createOffer(options?: CreateOfferOptions): Promise<CreatedOffer> {
    return supported(await this.ready(), "createOffer")(options);
  }

  async acceptSignal(signal: Uint8Array, options?: AcceptSignalOptions): Promise<AcceptedSignal> {
    return supported(await this.ready(), "acceptSignal")(signal, options);
  }

  async cancelOffer(sessionId: string): Promise<boolean> {
    return supported(await this.ready(), "cancelOffer")(sessionId);
  }

  async broadcast(options: Parameters<MeshPort["broadcast"]>[0]): Promise<number> {
    return (await this.ready()).broadcast(options);
  }

  async request<T = unknown>(options: Parameters<MeshPort["request"]>[0]): Promise<T> {
    return (await this.ready()).request<T>(options);
  }

  private ready(): Promise<MeshPort> {
    if (this.current) return Promise.resolve(this.current.port);
    if (this.failure) return Promise.reject(this.failure);
    if (this.closed) return Promise.reject(new PlexusStateError("The tab has left the mesh"));
    this.next ??= new DeferredPromise<MeshPort>();
    return this.next;
  }

  private register(type: string, declaration: HandlerDeclaration): SubscriptionInterface {
    // Pendant une reprise, rien à vérifier : le type sera déclaré au nouveau gateway.
    const subscription = this.current?.link.register(type, declaration);
    const entry = { declaration, subscription };
    this.handlers.set(type, entry);
    return {
      unsubscribe: () => {
        if (this.handlers.get(type) !== entry) return;
        this.handlers.delete(type);
        entry.subscription?.unsubscribe();
      },
    };
  }

  private attach(attachment: TabAttachment): void {
    const { port, link } = attachment;
    if (port.nodeId !== this.nodeId || port.userId !== this.lastUser.certificate.userId) {
      throw new TabTakeoverError("The browser's node changed: its keys were not kept");
    }
    this.current = attachment;
    if (this.knownUsers) port.setKnownUsers?.(this.knownUsers);
    const forward =
      <T>(target: Observable<T>) =>
      (value: T) =>
        target.next(value);
    this.subscriptions = [
      port.nodes.subscribe(forward(this.nodes)),
      port.users.subscribe(forward(this.users)),
      port.capacity.subscribe(forward(this.capacity)),
      port.onMessageReceived.subscribe(forward(this.onMessageReceived)),
      port.onRequest.subscribe(forward(this.onRequest)),
      port.onResponse.subscribe(forward(this.onResponse)),
      port.onRouteViolation.subscribe(forward(this.onRouteViolation)),
      port.onMessageDropped.subscribe(forward(this.onMessageDropped)),
      port.onError.subscribe(forward(this.onError)),
      ...(port.onSessionSettled
        ? [port.onSessionSettled.subscribe(forward(this.onSessionSettled))]
        : []),
    ];
    for (const [type, entry] of this.handlers) {
      try {
        entry.subscription = link.register(type, entry.declaration);
      } catch (error) {
        entry.subscription = undefined;
        this.onError.next({ context: `handle ${type}`, error });
      }
    }
    const now = Date.now();
    for (const [secret, expiresAt] of this.invites) {
      if (expiresAt < now) this.invites.delete(secret);
      else link.claimInvite(secret, expiresAt);
    }
    this.role$.next(attachment.role);
    this.next?.resolve(port);
    this.next = undefined;
  }

  private detach(): TabAttachment | undefined {
    const current = this.current;
    if (current) this.lastUser = current.port.user;
    this.current = undefined;
    for (const subscription of this.subscriptions) subscription.unsubscribe();
    this.subscriptions = [];
    for (const entry of this.handlers.values()) entry.subscription = undefined;
    return current;
  }

  /** L'onglet qui portait le nœud a disparu : le rejoindre à nouveau, ou le porter. */
  private lost(attachment: TabAttachment): void {
    if (this.closed || this.current !== attachment) return;
    this.detach();
    void this.rejoin();
  }

  private async rejoin(): Promise<void> {
    while (!this.closed) {
      try {
        const attachment = await joinOnce(this.rejoinNode, (lost) => this.lost(lost));
        if (this.closed) {
          await attachment.port.leave();
          return;
        }
        try {
          this.attach(attachment);
        } catch (error) {
          this.detach();
          await attachment.port.leave();
          throw error;
        }
        return;
      } catch (error) {
        this.onError.next({ context: "tabs", error });
        if (error instanceof TabTakeoverError) {
          // Rien ne peut plus passer par cet onglet.
          this.failure = error;
          this.next?.reject(error);
          this.next = undefined;
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
      }
    }
  }
}

type SignalMethod = "createOffer" | "acceptSignal" | "cancelOffer";

/** La méthode du port, liée ; `PlexusStateError` si son nœud ne porte pas les signaux de l'application. */
function supported<K extends SignalMethod>(port: MeshPort, method: K): NonNullable<MeshPort[K]> {
  const fn = port[method];
  if (!fn) throw new PlexusStateError("This node does not carry application signals");
  return fn.bind(port) as NonNullable<MeshPort[K]>;
}
