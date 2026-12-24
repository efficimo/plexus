import { Observable, ObservableValue, type SubscriptionInterface } from "@efficimo/observable";
import { RESERVED_PREFIX } from "../api/devices.js";
import type { MeshPort } from "../api/port.js";
import { PlexusStateError } from "../errors.js";
import type { Plexus } from "../Plexus.js";
import type { TypeRate } from "../rate/limits.js";
import type { AcceptSignalOptions, UserEntry } from "../types.js";
import type { TabChannel, TabEnvironment } from "./environment.js";
import {
  type EventName,
  type GatewayFrame,
  type HandlerDeclaration,
  type HandlerRegistry,
  handlerKeys,
  isFrame,
  type NodeSnapshot,
  type Operation,
  type SatelliteFrame,
  type TabLink,
  type TabRole,
  toWireError,
} from "./protocol.js";

/** Réponse quand aucun onglet ne traite le type demandé (même valeur que `NO_HANDLER`). */
const NO_HANDLER = "NO_HANDLER";

type IncomingRequest = Parameters<Parameters<Plexus["onRequest"]["subscribe"]>[0]>[0];

interface Tab {
  startedAt: number;
  /** Types traités par l'onglet : s'il les veut seul, et leur limite propre. */
  handlers: Map<string, HandlerDeclaration>;
  watch?: AbortController;
}

export interface GatewayHostOptions {
  namespace: string;
  tabId: string;
  startedAt: number;
  storage: { user: string; node: string };
  /** Appelé une fois le nœud quitté : libère le verrou du gateway. */
  onClose(): void;
}

/**
 * L'onglet qui porte le nœud du navigateur. Il le partage avec les autres onglets (satellites) :
 * il leur envoie son état, diffuse ce qu'il reçoit, envoie pour eux, et remet chaque requête
 * reçue au plus ancien onglet qui la traite.
 */
export class GatewayHost {
  /** Le nœud vu par la façade de cet onglet : `Plexus`, moins les requêtes remises à d'autres. */
  readonly port: MeshPort;
  readonly link: TabLink;

  private readonly channel: TabChannel;
  private readonly tabs = new Map<string, Tab>();
  /** Invitations par secret : l'onglet qui l'a créée recevra sa présentation. */
  private readonly invites = new Map<string, { tabId: string; expiresAt: number }>();
  /** Requêtes remises à un satellite, en attente de sa réponse. */
  private readonly forwarded = new Map<string, { tabId: string; request: IncomingRequest }>();
  private readonly localRequests$ = new Observable<IncomingRequest>();
  private readonly users$: ObservableValue<Record<string, UserEntry>>;
  private readonly subscriptions: SubscriptionInterface[];
  private closed = false;

  constructor(
    private readonly plexus: Plexus,
    private readonly environment: TabEnvironment,
    private readonly options: GatewayHostOptions,
  ) {
    this.tabs.set(options.tabId, { startedAt: options.startedAt, handlers: new Map() });
    this.channel = environment.channel(`${options.namespace}-tabs`);
    this.channel.onMessage((frame) => {
      if (isFrame<SatelliteFrame>(frame)) this.receive(frame);
    });
    this.users$ = new ObservableValue(plexus.users.getValue());

    const event = (name: EventName) => (payload: unknown) =>
      this.post({ kind: "event", name, payload });
    this.subscriptions = [
      plexus.nodes.subscribe((value) => this.post({ kind: "nodes", value })),
      plexus.users.subscribe((value) => {
        this.users$.next(value);
        this.post({ kind: "users", value });
      }),
      plexus.capacity.subscribe((value) => this.post({ kind: "capacity", value })),
      plexus.onMessageReceived.subscribe(event("message")),
      plexus.onResponse.subscribe(event("response")),
      plexus.onMessageDropped.subscribe(event("dropped")),
      plexus.onRouteViolation.subscribe(event("violation")),
      plexus.onSessionSettled.subscribe(event("session")),
      plexus.onError.subscribe(({ context, error }) =>
        this.post({
          kind: "event",
          name: "error",
          payload: { context, error: toWireError(error) },
        }),
      ),
      plexus.onRequest.subscribe((request) => this.dispatch(request)),
    ];

    this.port = {
      get nodeId() {
        return plexus.nodeId;
      },
      get userId() {
        return plexus.userId;
      },
      get user() {
        return plexus.user;
      },
      nodes: plexus.nodes,
      users: this.users$,
      capacity: plexus.capacity,
      onMessageReceived: plexus.onMessageReceived,
      onRequest: this.localRequests$,
      onResponse: plexus.onResponse,
      onRouteViolation: plexus.onRouteViolation,
      onMessageDropped: plexus.onMessageDropped,
      onError: plexus.onError,
      onSessionSettled: plexus.onSessionSettled,
      createOffer: (options) => plexus.createOffer(options),
      acceptSignal: (signal, options) => plexus.acceptSignal(signal, options),
      cancelOffer: (sessionId) => plexus.cancelOffer(sessionId),
      updateProfile: (profile) => this.updateProfile(profile),
      refreshRates: (userId) => plexus.refreshRates(userId),
      setKnownUsers: (userIds) => plexus.setKnownUsers(userIds),
      send: (options) => plexus.send(options),
      broadcast: (options) => plexus.broadcast(options),
      request: (options) => plexus.request(options),
      join: () => plexus.join(),
      leave: () => this.close(),
    };
    const self = options.tabId;
    this.link = {
      role: new ObservableValue<TabRole>("gateway"),
      register: (type, declaration) => {
        const conflict = this.conflict(self, type, declaration.exclusive);
        if (conflict) throw new PlexusStateError(conflict);
        this.tabs.get(self)?.handlers.set(type, declaration);
        this.publishHandlers();
        return {
          unsubscribe: () => {
            this.tabs.get(self)?.handlers.delete(type);
            this.publishHandlers();
          },
        };
      },
      claimInvite: (secret, expiresAt) => this.claimInvite(self, secret, expiresAt),
    };
  }

  /** Quitte le nœud : les satellites perdent leur gateway. */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    for (const subscription of this.subscriptions) subscription.unsubscribe();
    for (const tab of this.tabs.values()) tab.watch?.abort();
    for (const [id, { request }] of this.forwarded) {
      this.forwarded.delete(id);
      request.fail({ error: "TAB_CLOSED", type: request.stamps.type });
    }
    this.channel.close();
    try {
      await this.plexus.leave();
    } finally {
      this.options.onClose();
    }
  }

  /** Faux si le message n'a pas pu partir (corps impossible à cloner, canal fermé). */
  private post(frame: GatewayFrame): boolean {
    if (this.closed) return false;
    // Seul onglet : personne à prévenir (un message par événement sinon, cloné à chaque fois).
    if (this.tabs.size === 1) return true;
    try {
      this.channel.post(frame);
      return true;
    } catch {
      return false;
    }
  }

  private async updateProfile(profile: Parameters<Plexus["updateProfile"]>[0]): Promise<void> {
    await this.plexus.updateProfile(profile);
    this.post({ kind: "user", value: this.plexus.user });
    // Mon profil a changé : la façade relit `user` quand `users` émet.
    this.users$.next({ ...this.users$.getValue() });
  }

  private snapshot(): NodeSnapshot {
    return {
      nodeId: this.plexus.nodeId,
      tabId: this.options.tabId,
      user: this.plexus.user,
      nodes: this.plexus.nodes.getValue(),
      users: this.plexus.users.getValue(),
      capacity: this.plexus.capacity.getValue(),
      storage: this.options.storage,
      handlers: this.handlers(),
    };
  }

  private handlers(): HandlerRegistry {
    const registry: HandlerRegistry = {};
    for (const [tabId, tab] of this.ordered()) {
      for (const [type, { exclusive }] of tab.handlers) {
        const entry = registry[type] ?? { tabs: [], exclusive: false };
        registry[type] = { tabs: [...entry.tabs, tabId], exclusive: entry.exclusive || exclusive };
      }
    }
    return registry;
  }

  private ordered(): [string, Tab][] {
    return [...this.tabs].sort(([a, x], [b, y]) => x.startedAt - y.startedAt || a.localeCompare(b));
  }

  private publishHandlers(): void {
    this.post({ kind: "handlers", value: this.handlers() });
    // La limite d'un type est celle de l'onglet qui reçoit ses requêtes : le plus ancien.
    const rates: Record<string, TypeRate> = {};
    for (const [, tab] of this.ordered()) {
      for (const [type, { rate }] of tab.handlers) {
        if (rate && !Object.hasOwn(rates, type)) rates[type] = rate;
      }
    }
    this.plexus.setTypeRates(rates);
  }

  private conflict(tabId: string, type: string, exclusive: boolean): string | undefined {
    for (const [other, tab] of this.tabs) {
      if (other === tabId || !tab.handlers.has(type)) continue;
      if (exclusive || tab.handlers.get(type)?.exclusive) {
        return `Another tab already handles "${type}"${exclusive ? "" : " exclusively"}`;
      }
    }
    return undefined;
  }

  private claimInvite(tabId: string, secret: string, expiresAt: number): void {
    const now = Date.now();
    for (const [key, invite] of this.invites) {
      if (invite.expiresAt < now) this.invites.delete(key);
    }
    this.invites.set(secret, { tabId, expiresAt });
  }

  /** Onglet qui traitera la requête, ou `undefined` si aucun. */
  private target(request: IncomingRequest): string | undefined {
    const { type } = request.stamps;
    if (type.startsWith(RESERVED_PREFIX)) {
      // Une invitation va à l'onglet qui l'a créée ; le reste, au gateway (même clé partout).
      const secret = (request.body as { secret?: unknown } | null)?.secret;
      const invite = typeof secret === "string" ? this.invites.get(secret) : undefined;
      return invite && this.tabs.has(invite.tabId) ? invite.tabId : this.options.tabId;
    }
    // Le handler le plus précis l'emporte (nœud, utilisateur, tous), puis l'onglet le plus ancien.
    const tabs = this.ordered();
    for (const key of handlerKeys(type, request.stamps.from, request.user?.userId)) {
      const found = tabs.find(([, tab]) => tab.handlers.has(key));
      if (found) return found[0];
    }
    return undefined;
  }

  private dispatch(request: IncomingRequest): void {
    const tabId = this.target(request);
    if (!tabId) {
      request.fail({ error: NO_HANDLER, type: request.stamps.type });
      return;
    }
    if (tabId === this.options.tabId) {
      this.localRequests$.next(request);
      return;
    }
    const id = crypto.randomUUID();
    this.forwarded.set(id, { tabId, request });
    const { stamps, body, user, route } = request;
    if (!this.post({ kind: "request", to: tabId, id, event: { stamps, body, user, route } })) {
      this.forwarded.delete(id);
      request.fail({ error: "TAB_UNREACHABLE", type: stamps.type });
    }
  }

  private receive(frame: SatelliteFrame): void {
    if (this.closed) return;
    switch (frame.kind) {
      case "hello":
        this.welcome(frame.from, frame.startedAt);
        return;
      case "bye":
        this.drop(frame.from);
        return;
    }
    const tab = this.tabs.get(frame.from);
    if (!tab) {
      // Onglet inconnu (tenu pour fermé, ou arrivé avant une reprise) : son opération échoue
      // tout de suite, au lieu de rester en attente chez lui. Directement sur le canal : `post`
      // se tait quand le gateway se croit seul.
      if (frame.kind === "op") {
        const error = new PlexusStateError("The gateway tab does not know this tab");
        try {
          this.channel.post({
            kind: "result",
            to: frame.from,
            id: frame.id,
            ok: false,
            error: toWireError(error),
          } satisfies GatewayFrame);
        } catch {
          // Canal fermé : l'onglet n'attend plus.
        }
      }
      return;
    }
    switch (frame.kind) {
      case "handlers":
        this.setHandlers(frame.from, tab, frame.types);
        return;
      case "invite":
        this.claimInvite(frame.from, frame.secret, frame.expiresAt);
        return;
      case "op":
        void this.run(frame.from, frame.id, frame.op, frame.args);
        return;
      case "reply": {
        const forwarded = this.forwarded.get(frame.id);
        if (!forwarded || forwarded.tabId !== frame.from) return;
        this.forwarded.delete(frame.id);
        if (frame.ok) forwarded.request.reply(frame.body);
        else forwarded.request.fail(frame.body);
        return;
      }
    }
  }

  private welcome(tabId: string, startedAt: number): void {
    if (!this.tabs.has(tabId)) {
      const watch = new AbortController();
      this.tabs.set(tabId, { startedAt, handlers: new Map(), watch });
      // L'onglet garde son verrou tant qu'il vit : l'obtenir, c'est le savoir fermé.
      this.environment
        .lock(`${this.options.namespace}-tab-${tabId}`, { signal: watch.signal }, () =>
          this.drop(tabId),
        )
        .catch(() => undefined);
    }
    this.post({ kind: "state", to: tabId, snapshot: this.snapshot() });
  }

  private drop(tabId: string): void {
    const tab = this.tabs.get(tabId);
    if (!tab || tabId === this.options.tabId) return;
    this.tabs.delete(tabId);
    tab.watch?.abort();
    for (const [secret, invite] of this.invites) {
      if (invite.tabId === tabId) this.invites.delete(secret);
    }
    for (const [id, forwarded] of this.forwarded) {
      if (forwarded.tabId !== tabId) continue;
      this.forwarded.delete(id);
      forwarded.request.fail({ error: "TAB_CLOSED", type: forwarded.request.stamps.type });
    }
    this.publishHandlers();
  }

  private setHandlers(
    tabId: string,
    tab: Tab,
    types: ({ type: string } & HandlerDeclaration)[],
  ): void {
    const next = new Map<string, HandlerDeclaration>();
    for (const { type, exclusive, rate } of types) {
      // Course entre deux onglets : le premier déclaré garde le type.
      const conflict = tab.handlers.has(type) ? undefined : this.conflict(tabId, type, exclusive);
      if (conflict) this.post({ kind: "refused", to: tabId, type, reason: conflict });
      else next.set(type, { exclusive, ...(rate && { rate }) });
    }
    tab.handlers = next;
    this.publishHandlers();
  }

  private async run(tabId: string, id: string, op: Operation, args: unknown): Promise<void> {
    try {
      const value = await this.execute(op, args);
      if (!this.post({ kind: "result", to: tabId, id, ok: true, value })) {
        throw new PlexusStateError("The result could not be passed to the tab");
      }
    } catch (error) {
      this.post({ kind: "result", to: tabId, id, ok: false, error: toWireError(error) });
    }
  }

  private execute(op: Operation, args: unknown): Promise<unknown> {
    switch (op) {
      case "send":
        return this.plexus.send(args as Parameters<Plexus["send"]>[0]);
      case "broadcast":
        return this.plexus.broadcast(args as Parameters<Plexus["broadcast"]>[0]);
      case "request":
        return this.plexus.request(args as Parameters<Plexus["request"]>[0]);
      case "updateProfile":
        return this.updateProfile(args as Parameters<Plexus["updateProfile"]>[0]);
      case "refreshRates":
        this.plexus.refreshRates((args as { userId?: string }).userId);
        return Promise.resolve();
      case "createOffer":
        return this.plexus.createOffer(args as Parameters<Plexus["createOffer"]>[0]);
      case "acceptSignal": {
        const { signal, options } = args as {
          signal: Uint8Array;
          options?: AcceptSignalOptions;
        };
        return this.plexus.acceptSignal(signal, options);
      }
      case "cancelOffer":
        return Promise.resolve(this.plexus.cancelOffer((args as { sessionId: string }).sessionId));
    }
  }
}
