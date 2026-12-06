/**
 * Limites de débit par pair : par voisin direct (avant toute vérification) et par utilisateur
 * émetteur (après). Conception : `docs/rate-limit.md`.
 */

/** Débit d'un seau à jetons : `messages` par seconde, `burst` au plus (défaut : 2 × `messages`). */
export interface Rate {
  messages: number;
  burst?: number;
}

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
   * File de l'émetteur : un envoi attend que les limites annoncées par ses pairs le laissent
   * partir ; au-delà de `maxPending` envois en attente ou de `maxWaitMs`, `PlexusRateLimitError`.
   */
  queue: { maxPending: number; maxWaitMs: number };
}

export type RatePreset = "balanced" | "strict" | "trusted" | "realtime";

type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K] };

/**
 * `false` : aucune limite. Un preset tel quel, ou un preset (défaut : `balanced`) dont les champs
 * précisés remplacent les siens, sous-champ par sous-champ.
 */
export type RateOptions = false | RatePreset | ({ preset?: RatePreset } & DeepPartial<RateLimits>);

const MINUTE = 60_000;

export const RATE_PRESETS: Readonly<Record<RatePreset, Readonly<RateLimits>>> = {
  /** Une application ordinaire, réseau mi-ouvert. */
  balanced: {
    perLink: { messages: 200, bytes: 2_000_000 },
    perOrigin: { messages: 50, broadcasts: 5, requests: 32 },
    strangers: { messages: 200 },
    strangerMs: 5 * MINUTE,
    relayFactor: 4,
    queue: { maxPending: 1_000, maxWaitMs: 5_000 },
  },
  /** Un réseau public, où n'importe qui peut entrer. */
  strict: {
    perLink: { messages: 100, bytes: 1_000_000 },
    perOrigin: { messages: 20, broadcasts: 1, requests: 32 },
    strangers: { messages: 50 },
    strangerMs: 15 * MINUTE,
    relayFactor: 4,
    queue: { maxPending: 1_000, maxWaitMs: 5_000 },
  },
  /** Une équipe fermée : `accept` filtre déjà à l'entrée. Les étrangers restent bridés. */
  trusted: {
    perLink: { messages: 1_000, bytes: 10_000_000 },
    perOrigin: { messages: 300, broadcasts: 20, requests: 128 },
    strangers: { messages: 50 },
    strangerMs: 5 * MINUTE,
    relayFactor: 4,
    queue: { maxPending: 1_000, maxWaitMs: 5_000 },
  },
  /** Curseurs, jeu, télémétrie à haute fréquence. */
  realtime: {
    perLink: { messages: 1_000, bytes: 5_000_000 },
    perOrigin: { messages: 200, broadcasts: 10, requests: 32 },
    strangers: { messages: 200 },
    strangerMs: 5 * MINUTE,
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
  const { preset = "balanced", ...fields } = options;
  const base = RATE_PRESETS[preset];
  if (!base) throw new TypeError(`Unknown rate preset "${preset}"`);
  return merge(structuredClone(base) as RateLimits, fields) as RateLimits;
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

  constructor(
    readonly limits: RateLimits,
    private readonly now: () => number = Date.now,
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
      const { perLink } = this.limits;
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

  forgetLink(nodeId: string): void {
    this.links.delete(nodeId);
  }

  /**
   * Message vérifié d'un utilisateur : `delivered` (qui m'est adressé), `broadcast` (compté à
   * chaque saut) ou `relayed` (que je fais passer). Un étranger puise aussi dans le seau commun.
   */
  admit(
    origin: string,
    kind: "delivered" | "broadcast" | "relayed",
    stranger: boolean,
  ): Refusal | undefined {
    const { perOrigin, relayFactor } = this.limits;
    const rate: Rate =
      kind === "broadcast"
        ? { messages: perOrigin.broadcasts }
        : kind === "relayed"
          ? { messages: relayFactor * perOrigin.messages, burst: relayFactor * burstOf(perOrigin) }
          : perOrigin;
    const retryAfter = this.origins.take(
      [{ key: `${kind}:${origin}`, rate }],
      stranger ? [this.strangers] : [],
    );
    return retryAfter === undefined ? undefined : { retryAfter };
  }

  /**
   * Peut-on encore répondre `RATE_LIMITED` à cette origine ? Au-delà de deux fois sa limite, plus
   * de réponse : répondre à un flood l'amplifierait.
   */
  mayRefuse(origin: string): boolean {
    return this.refusals.take([{ key: origin, rate: this.limits.perOrigin }]) === undefined;
  }

  /** Une requête de cette origine commence : faux si elle en a déjà trop en cours. */
  startRequest(origin: string): boolean {
    const count = this.inflight.get(origin) ?? 0;
    if (count >= this.limits.perOrigin.requests) return false;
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
