import { type AnnouncedLimits, MAX_ANNOUNCED_TYPES } from "../wire.js";

/**
 * Limites de débit par pair : par voisin direct (avant toute vérification) et par utilisateur
 * émetteur (après). Conception : `docs/rate-limit.md`.
 */

/** Débit d'un seau à jetons : `messages` par seconde, `burst` au plus (défaut : 2 × `messages`). */
export interface Rate {
  messages: number;
  burst?: number;
}

/**
 * Limite propre à un type de message : elle remplace `perOrigin` pour les messages et requêtes de
 * ce type qui me sont adressés. `announce: false` la tait dans l'annonce de route.
 */
export type TypeRate = Rate & { announce?: boolean };

export interface RateLimits {
  /** Par voisin direct, tout trafic confondu (relayé compris), en trames et en octets par seconde. */
  perLink: Rate & { bytes: number };
  /**
   * Par utilisateur émetteur (`userId`) : messages qui me sont adressés, `broadcast` (comptés à
   * chaque saut), et requêtes en cours (`requests`).
   */
  perOrigin: Rate & { broadcasts: number; requests: number };
  /** Seau commun à tous les utilisateurs étrangers, en plus du leur. */
  strangers: Rate;
  /** Un utilisateur cesse d'être étranger quand l'un de ses nœuds est pair direct depuis ce délai. */
  strangerMs: number;
  /** Un relais laisse passer, pour chaque origine, `relayFactor × perOrigin.messages`. */
  relayFactor: number;
  /**
   * Un voisin qui dépasse sa limite par lien trois fois en une minute voit le lien fermé, et son
   * `nodeId` refusé en lien direct pendant ce délai.
   */
  banMs: number;
  /**
   * File de l'émetteur : un envoi attend que les limites annoncées par ses pairs le laissent
   * partir ; au-delà de `maxPending` envois en attente ou de `maxWaitMs`, `PlexusRateLimitError`.
   */
  queue: { maxPending: number; maxWaitMs: number };
  /** Limites par type (`docs/rate-limit.md`) ; l'option `rate` de `handle` l'emporte. */
  types?: Record<string, TypeRate>;
  /** Surcharge par pair (`docs/rate-limit.md`) : appelée une fois par utilisateur ou voisin. */
  for?: RateFor;
}

/** Le pair dont `rate.for` règle les limites. */
export interface RatePeer {
  userId: string;
  nodeId: string;
  /** Voisin direct : la surcharge vaut aussi pour la limite par lien. */
  direct: boolean;
}

/**
 * Ce qu'une surcharge par pair peut changer : les limites qui se comptent par pair. Un preset tel
 * quel ; un preset et des champs ; ou des champs seuls, qui remplacent ceux de la base globale.
 */
export type PeerRateOverride =
  | RatePreset
  | ({ preset?: RatePreset } & DeepPartial<Pick<RateLimits, "perLink" | "perOrigin">> & {
        types?: Record<string, TypeRate>;
      });

/** `rate.for` : une surcharge pour ce pair, ou `undefined` pour garder la base globale. */
export type RateFor = (peer: RatePeer) => PeerRateOverride | undefined;

/** Limites effectives pour un pair surchargé. */
interface PeerLimits {
  perLink: RateLimits["perLink"];
  perOrigin: RateLimits["perOrigin"];
  types: Record<string, TypeRate>;
}

export type RatePreset = "balanced" | "strict" | "trusted" | "realtime";

type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K] };

/**
 * `false` : aucune limite. Un preset tel quel, ou un preset (défaut : `balanced`) dont les champs
 * précisés remplacent les siens, sous-champ par sous-champ.
 */
export type RateOptions =
  | false
  | RatePreset
  | ({ preset?: RatePreset } & DeepPartial<Omit<RateLimits, "types" | "for">> & {
        types?: Record<string, TypeRate>;
        for?: RateFor;
      });

const MINUTE = 60_000;

export const RATE_PRESETS: Readonly<Record<RatePreset, Readonly<RateLimits>>> = {
  /** Une application ordinaire, réseau mi-ouvert. */
  balanced: {
    perLink: { messages: 200, bytes: 2_000_000 },
    perOrigin: { messages: 50, broadcasts: 5, requests: 32 },
    strangers: { messages: 200 },
    strangerMs: 5 * MINUTE,
    banMs: 10 * MINUTE,
    relayFactor: 4,
    queue: { maxPending: 1_000, maxWaitMs: 5_000 },
  },
  /** Un réseau public, où n'importe qui peut entrer. */
  strict: {
    perLink: { messages: 100, bytes: 1_000_000 },
    perOrigin: { messages: 20, broadcasts: 1, requests: 32 },
    strangers: { messages: 50 },
    strangerMs: 15 * MINUTE,
    banMs: 60 * MINUTE,
    relayFactor: 4,
    queue: { maxPending: 1_000, maxWaitMs: 5_000 },
  },
  /** Une équipe fermée : `accept` filtre déjà à l'entrée. Les étrangers restent bridés. */
  trusted: {
    perLink: { messages: 1_000, bytes: 10_000_000 },
    perOrigin: { messages: 300, broadcasts: 20, requests: 128 },
    strangers: { messages: 50 },
    strangerMs: 5 * MINUTE,
    banMs: 10 * MINUTE,
    relayFactor: 4,
    queue: { maxPending: 1_000, maxWaitMs: 5_000 },
  },
  /** Curseurs, jeu, télémétrie à haute fréquence. */
  realtime: {
    perLink: { messages: 1_000, bytes: 5_000_000 },
    perOrigin: { messages: 200, broadcasts: 10, requests: 32 },
    strangers: { messages: 200 },
    strangerMs: 5 * MINUTE,
    banMs: 10 * MINUTE,
    relayFactor: 4,
    queue: { maxPending: 1_000, maxWaitMs: 5_000 },
  },
};

/** Limites effectives, ou `undefined` si `rate: false`. */
export function resolveRate(options: RateOptions | undefined): RateLimits | undefined {
  if (options === false) return undefined;
  if (options === undefined || typeof options === "string") {
    const preset = RATE_PRESETS[options ?? "balanced"];
    if (!preset) throw new TypeError(`Unknown rate preset "${String(options)}"`);
    return structuredClone(preset) as RateLimits;
  }
  const { preset = "balanced", types, for: forPeer, ...fields } = options;
  if (forPeer !== undefined && typeof forPeer !== "function") {
    throw new TypeError("rate.for must be a function");
  }
  const base = RATE_PRESETS[preset];
  if (!base) throw new TypeError(`Unknown rate preset "${preset}"`);
  const limits = merge(structuredClone(base) as RateLimits, fields) as RateLimits;
  if (types) {
    for (const [type, rate] of Object.entries(types)) checkTypeRate(type, rate);
    limits.types = { ...types };
  }
  if (forPeer) limits.for = forPeer;
  return limits;
}

/**
 * Limites d'un pair surchargé : un preset tel quel, un preset et des champs, ou des champs qui
 * remplacent ceux de `base`. Lève une `TypeError` si le résultat n'est pas un débit valide.
 */
export function resolvePeerRate(base: RateLimits, override: PeerRateOverride): PeerLimits {
  const { preset, types, fields } =
    typeof override === "string"
      ? { preset: override, types: undefined, fields: {} }
      : (({ preset, types, ...fields }) => ({ preset, types, fields }))(override);
  const from = preset === undefined ? base : RATE_PRESETS[preset];
  if (!from) throw new TypeError(`Unknown rate preset "${String(preset)}"`);
  const resolved = merge(
    { perLink: { ...from.perLink }, perOrigin: { ...from.perOrigin } },
    fields,
  ) as Pick<RateLimits, "perLink" | "perOrigin">;
  checkTypeRate("perLink", resolved.perLink);
  checkTypeRate("perOrigin", resolved.perOrigin);
  for (const [type, rate] of Object.entries(types ?? {})) checkTypeRate(type, rate);
  return { ...resolved, types: { ...types } };
}

/** Un débit : strictement positif, avec une rafale au moins égale à 1. */
export function checkTypeRate(type: string, rate: TypeRate): void {
  const positive = (value: unknown) =>
    typeof value === "number" && Number.isFinite(value) && value > 0;
  if (
    !positive(rate?.messages) ||
    (rate.burst !== undefined && !(positive(rate.burst) && rate.burst >= 1))
  ) {
    throw new TypeError(`Invalid rate for "${type}"`);
  }
}

function merge<T extends object>(base: T, fields: object): T {
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    const target = base as Record<string, unknown>;
    target[key] =
      typeof value === "object" && value !== null && typeof target[key] === "object"
        ? merge({ ...(target[key] as object) }, value)
        : value;
  }
  return base;
}

/** Seau à jetons : se remplit de `rate` jetons par seconde, jusqu'à `burst`. */
export class TokenBucket {
  private tokens: number;
  private last: number;

  constructor(
    private readonly rate: number,
    private readonly burst: number,
    now: number,
  ) {
    this.tokens = burst;
    this.last = now;
  }

  /** Jetons disponibles maintenant. */
  available(now: number): number {
    this.tokens = Math.min(this.burst, this.tokens + ((now - this.last) / 1000) * this.rate);
    this.last = now;
    return this.tokens;
  }

  take(cost: number, now: number): boolean {
    if (this.available(now) < cost) return false;
    this.tokens -= cost;
    return true;
  }

  /** Millisecondes avant que `cost` jetons soient disponibles. */
  retryAfter(cost: number, now: number): number {
    const missing = cost - this.available(now);
    return missing <= 0 ? 0 : Math.ceil((missing / this.rate) * 1000);
  }

  /** Plein et inutilisé : peut être oublié sans rien changer. */
  idle(now: number): boolean {
    return this.available(now) >= this.burst;
  }
}

const MAX_BUCKETS = 10_000;

/** Des seaux par clé, oubliés quand ils sont pleins, en nombre borné. */
export class BucketMap {
  private readonly buckets = new Map<string, TokenBucket>();

  constructor(private readonly now: () => number = Date.now) {}

  /**
   * Prend `cost` jetons dans chacun des seaux demandés, ou dans aucun. Retourne `undefined` si
   * c'est fait, sinon l'attente en millisecondes avant que ce soit possible.
   */
  take(
    wanted: { key: string; rate: Rate }[],
    shared: TokenBucket[] = [],
    cost = 1,
  ): number | undefined {
    const now = this.now();
    const buckets = [...wanted.map(({ key, rate }) => this.bucket(key, rate, now)), ...shared];
    const short = buckets.filter((bucket) => bucket.available(now) < cost);
    if (short.length > 0) return Math.max(...short.map((bucket) => bucket.retryAfter(cost, now)));
    for (const bucket of buckets) bucket.take(cost, now);
    return undefined;
  }

  private bucket(key: string, rate: Rate, now: number): TokenBucket {
    let bucket = this.buckets.get(key);
    if (!bucket) {
      if (this.buckets.size >= MAX_BUCKETS) this.prune(now);
      bucket = new TokenBucket(rate.messages, burstOf(rate), now);
      this.buckets.set(key, bucket);
    }
    return bucket;
  }

  /** Oublie les seaux pleins ; s'il n'y en a pas, les plus anciens (ils repartiront pleins). */
  private prune(now: number): void {
    for (const [key, bucket] of this.buckets) {
      if (bucket.idle(now)) this.buckets.delete(key);
    }
    if (this.buckets.size < MAX_BUCKETS) return;
    const excess = this.buckets.size - MAX_BUCKETS / 2;
    for (const key of [...this.buckets.keys()].slice(0, excess)) this.buckets.delete(key);
  }
}

/** Le refus : l'attente avant de réessayer, en millisecondes. */
export type Refusal = { retryAfter: number };

/**
 * Les limites d'un nœud. Le seau commun des étrangers est gardé à part : un attaquant qui remplit
 * la table des seaux ne peut pas le faire oublier.
 */
export class RateLimiter {
  private readonly origins: BucketMap;
  private readonly refusals: BucketMap;
  private readonly strangers: TokenBucket;
  private readonly links = new Map<string, { frames: TokenBucket; bytes: TokenBucket }>();
  private readonly inflight = new Map<string, number>();
  /** Limites par type déclarées là où le type est traité (`handle`) : prioritaires. */
  private handlerRates: Record<string, TypeRate> = {};
  /** `rate.for`, par utilisateur (limites par origine) : `null` pour la base globale. */
  private readonly peerOrigins = new Map<string, PeerLimits | null>();
  /** `rate.for`, par voisin direct (limite par lien), avec l'utilisateur du voisin. */
  private readonly peerLinks = new Map<string, { userId: string; limits: PeerLimits | null }>();

  constructor(
    readonly limits: RateLimits,
    private readonly now: () => number = Date.now,
    /** Un `rate.for` qui lève ou rend une limite invalide : la base globale s'applique. */
    private readonly onForError: (peer: RatePeer, error: unknown) => void = () => {},
  ) {
    this.origins = new BucketMap(now);
    this.refusals = new BucketMap(now);
    const { strangers } = limits;
    this.strangers = new TokenBucket(strangers.messages, burstOf(strangers), now());
  }

  /** Trame reçue d'un voisin direct, avant de la décoder : faux si elle dépasse sa limite. */
  admitFrame(nodeId: string, bytes: number): boolean {
    const now = this.now();
    let link = this.links.get(nodeId);
    if (!link) {
      const perLink = this.peerLinks.get(nodeId)?.limits?.perLink ?? this.limits.perLink;
      link = {
        frames: new TokenBucket(perLink.messages, burstOf(perLink), now),
        bytes: new TokenBucket(perLink.bytes, 2 * perLink.bytes, now),
      };
      this.links.set(nodeId, link);
    }
    if (link.frames.available(now) < 1 || link.bytes.available(now) < bytes) return false;
    link.frames.take(1, now);
    link.bytes.take(bytes, now);
    return true;
  }

  /** Millisecondes avant que ce voisin puisse à nouveau envoyer une trame. */
  linkRetryAfter(nodeId: string): number {
    const link = this.links.get(nodeId);
    return link ? link.frames.retryAfter(1, this.now()) : 0;
  }

  /** Remplace les limites déclarées par `handle`. Vrai si l'annonce change. */
  setHandlerRates(rates: Record<string, TypeRate>): boolean {
    for (const [type, rate] of Object.entries(rates)) checkTypeRate(type, rate);
    const before = JSON.stringify(this.announcedTypes());
    this.handlerRates = { ...rates };
    return JSON.stringify(this.announcedTypes()) !== before;
  }

  /**
   * Limite propre à `type` : celle de la surcharge du pair, sinon celle de `handle`, sinon `types`
   * de la configuration.
   */
  typeRate(type: string, peer?: PeerLimits | null): TypeRate | undefined {
    if (peer && Object.hasOwn(peer.types, type)) return peer.types[type];
    return Object.hasOwn(this.handlerRates, type)
      ? this.handlerRates[type]
      : this.limits.types && Object.hasOwn(this.limits.types, type)
        ? this.limits.types[type]
        : undefined;
  }

  /** Les limites par type à annoncer : sans `announce: false`, par ordre de nom, 32 au plus. */
  announcedTypes(): Record<string, Rate> {
    const types = new Set([
      ...Object.keys(this.limits.types ?? {}),
      ...Object.keys(this.handlerRates),
    ]);
    const announced: Record<string, Rate> = {};
    for (const type of [...types].sort()) {
      const rate = this.typeRate(type);
      if (!rate || rate.announce === false) continue;
      if (Object.keys(announced).length >= MAX_ANNOUNCED_TYPES) break;
      announced[type] = {
        messages: rate.messages,
        ...(rate.burst !== undefined && { burst: rate.burst }),
      };
    }
    return announced;
  }

  forgetLink(nodeId: string): void {
    this.links.delete(nodeId);
    this.peerLinks.delete(nodeId);
  }

  /** Ouverture d'un lien direct, avant sa première trame : `rate.for` règle sa limite par lien. */
  meetLink(nodeId: string, userId: string): RateLimits["perLink"] {
    if (!this.peerLinks.has(nodeId)) {
      this.peerLinks.set(nodeId, {
        userId,
        limits: this.override({ userId, nodeId, direct: true }),
      });
    }
    return this.peerLinks.get(nodeId)?.limits?.perLink ?? this.limits.perLink;
  }

  /**
   * Oublie ce que `rate.for` a rendu pour `userId`, ou pour tous : la surcharge est recalculée à
   * la prochaine rencontre. Les liens directs de ces utilisateurs reprennent leur limite par lien
   * sur-le-champ (seau neuf, plein). Rend les voisins directs concernés, pour leur renvoyer la
   * trame `limits`.
   */
  refresh(userId?: string): string[] {
    if (userId === undefined) this.peerOrigins.clear();
    else this.peerOrigins.delete(userId);
    const nodeIds: string[] = [];
    for (const [nodeId, link] of this.peerLinks) {
      if (userId !== undefined && link.userId !== userId) continue;
      this.peerLinks.set(nodeId, {
        userId: link.userId,
        limits: this.override({ userId: link.userId, nodeId, direct: true }),
      });
      this.links.delete(nodeId);
      nodeIds.push(nodeId);
    }
    return nodeIds;
  }

  /**
   * Limites de cette origine : celles de `rate.for`, appelé à sa première rencontre (`from` : le
   * nœud par lequel on la rencontre) puis gardé, ou `null` pour la base globale.
   */
  private peerOf(origin: string, from?: { nodeId: string; direct: boolean }): PeerLimits | null {
    const known = this.peerOrigins.get(origin);
    if (known !== undefined || !this.limits.for) return known ?? null;
    // Sans utilisateur connu ou sans nœud d'origine, rien à demander à `rate.for`.
    if (!from || origin.startsWith("node:")) return null;
    const limits = this.override({ userId: origin, nodeId: from.nodeId, direct: from.direct });
    if (this.peerOrigins.size >= MAX_BUCKETS) {
      const oldest = this.peerOrigins.keys().next().value;
      if (oldest !== undefined) this.peerOrigins.delete(oldest);
    }
    this.peerOrigins.set(origin, limits);
    return limits;
  }

  private override(peer: RatePeer): PeerLimits | null {
    if (!this.limits.for) return null;
    try {
      const override = this.limits.for(peer);
      return override === undefined ? null : resolvePeerRate(this.limits, override);
    } catch (error) {
      this.onForError(peer, error);
      return null;
    }
  }

  /** Cette origine a une surcharge (`rate.for`) : elle n'est jamais étrangère. */
  overridden(origin: string): boolean {
    return this.peerOf(origin) !== null;
  }

  /**
   * Ce que ce nœud accepte de cette origine, sous la forme d'une annonce : réponse à
   * `plexus:limits`, et trame `limits` d'un voisin direct surchargé. Les types tus restent tus.
   */
  limitsFor(origin: string, from?: { nodeId: string; direct: boolean }): AnnouncedLimits {
    const peer = this.peerOf(origin, from);
    const { messages, burst, broadcasts } = peer?.perOrigin ?? this.limits.perOrigin;
    const types: Record<string, Rate> = {};
    const names = new Set([
      ...Object.keys(this.announcedTypes()),
      ...Object.keys(peer?.types ?? {}),
    ]);
    for (const type of [...names].sort()) {
      const rate = this.typeRate(type, peer);
      if (!rate || rate.announce === false) continue;
      if (Object.keys(types).length >= MAX_ANNOUNCED_TYPES) break;
      types[type] = {
        messages: rate.messages,
        ...(rate.burst !== undefined && { burst: rate.burst }),
      };
    }
    return {
      perOrigin: { messages, ...(burst !== undefined && { burst }), broadcasts },
      ...(Object.keys(types).length > 0 && { types }),
    };
  }

  /**
   * Message vérifié d'un utilisateur : `delivered` (qui m'est adressé), `broadcast` (compté à
   * chaque saut) ou `relayed` (que je fais passer). Un étranger puise aussi dans le seau commun.
   * Un message adressé d'un type qui a sa propre limite (`typeRate`) puise dans le seau de ce type
   * au lieu de `perOrigin`.
   */
  admit(
    origin: string,
    kind: "delivered" | "broadcast" | "relayed",
    stranger: boolean,
    type?: string,
    from?: { nodeId: string; direct: boolean },
  ): Refusal | undefined {
    const peer = this.peerOf(origin, from);
    const { relayFactor } = this.limits;
    const perOrigin = peer?.perOrigin ?? this.limits.perOrigin;
    const typed =
      kind === "delivered" && type !== undefined ? this.typeRate(type, peer) : undefined;
    const rate: Rate =
      kind === "broadcast"
        ? { messages: perOrigin.broadcasts }
        : kind === "relayed"
          ? { messages: relayFactor * perOrigin.messages, burst: relayFactor * burstOf(perOrigin) }
          : (typed ?? perOrigin);
    // Le débit fait partie de la clé : une limite qui change donne un seau neuf.
    const key = `${typed ? `type:${type}` : kind}:${origin}|${rate.messages}|${rate.burst ?? ""}`;
    // Un utilisateur surchargé n'est jamais étranger.
    const shared = stranger && !peer ? [this.strangers] : [];
    const retryAfter = this.origins.take([{ key, rate }], shared);
    return retryAfter === undefined ? undefined : { retryAfter };
  }

  /**
   * Peut-on encore répondre `RATE_LIMITED` à cette origine ? Au-delà de deux fois sa limite, plus
   * de réponse : répondre à un flood l'amplifierait.
   */
  mayRefuse(origin: string): boolean {
    const rate = this.peerOf(origin)?.perOrigin ?? this.limits.perOrigin;
    return this.refusals.take([{ key: origin, rate }]) === undefined;
  }

  /** Une requête de cette origine commence : faux si elle en a déjà trop en cours. */
  startRequest(origin: string): boolean {
    const count = this.inflight.get(origin) ?? 0;
    const { requests } = this.peerOf(origin)?.perOrigin ?? this.limits.perOrigin;
    if (count >= requests) return false;
    this.inflight.set(origin, count + 1);
    return true;
  }

  endRequest(origin: string): void {
    const count = (this.inflight.get(origin) ?? 1) - 1;
    if (count > 0) this.inflight.set(origin, count);
    else this.inflight.delete(origin);
  }
}

function burstOf(rate: Rate): number {
  return rate.burst ?? 2 * rate.messages;
}
