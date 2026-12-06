import { ObservableValue } from "@efficimo/observable";
import type { UserMetadata, UserProfile } from "../identity/user.js";
import type { ReadonlyObservableValue } from "../observable.js";
import type { NodeEntry, UserEntry } from "../types.js";

/** Un utilisateur du carnet (`mesh.seen`), en ligne ou non. */
export interface SeenUser {
  readonly userId: string;
  /** Métadonnées de son profil le plus récent vu. */
  readonly profile: UserMetadata;
  /** En ligne : l'un de ses nœuds est joignable. Sa poignée est alors dans `mesh.users`. */
  readonly online: boolean;
  /** Dernier instant où on l'a vu en ligne (la dernière mise à jour du maillage s'il l'est). */
  readonly lastSeen: number;
}

/** Réglages du carnet des utilisateurs vus (`docs/seen.md`). */
export interface SeenOptions {
  /** Nombre maximal d'utilisateurs gardés (défaut : 500). */
  maxUsers?: number;
  /** Un utilisateur pas revu depuis ce délai est oublié (défaut : 30 jours). */
  ttlMs?: number;
}

/** Ce que le carnet garde d'un utilisateur. Le profil, signé, se vérifie seul (`verifyProfile`). */
export interface SeenRecord {
  profile: UserProfile;
  lastSeen: number;
  /** L'un de ses nœuds a été pair direct de ce nœud. */
  direct: boolean;
  /**
   * Confiance acquise : l'un de ses nœuds a été pair direct pendant `rate.strangerMs`. Rendue au
   * nœud au démarrage (`setKnownUsers`) : il n'est plus étranger. Absent des anciens carnets.
   */
  trusted?: boolean;
}

const DAY = 24 * 60 * 60_000;
export const SEEN_DEFAULTS: Required<SeenOptions> = { maxUsers: 500, ttlMs: 30 * DAY };

/**
 * Carnet des utilisateurs vus : ceux du maillage, plus ceux qui l'ont quitté depuis moins de
 * `ttlMs`, au plus `maxUsers`. Au-delà, il oublie d'abord les utilisateurs jamais vus en pair
 * direct, du plus ancien au plus récent : un flot de fausses identités relayées ne chasse pas
 * les utilisateurs avec qui ce nœud a eu un lien. Un utilisateur en ligne n'est jamais oublié.
 */
export class SeenBook {
  readonly users: ReadonlyObservableValue<SeenUser[]>;

  private readonly records = new Map<string, SeenRecord>();
  private online = new Set<string>();
  private readonly users$ = new ObservableValue<SeenUser[]>([]);
  private readonly limits: Required<SeenOptions>;
  private last: { users: Record<string, UserEntry>; nodes: Record<string, NodeEntry> } = {
    users: {},
    nodes: {},
  };
  private signature = "";

  constructor(
    /** L'utilisateur de ce nœud : `mesh.me` le décrit, il n'entre pas dans le carnet. */
    private readonly self: () => string,
    /** `false` : seuls les utilisateurs en ligne, rien n'est gardé après leur départ. */
    options: SeenOptions | false = {},
    private readonly now: () => number = Date.now,
  ) {
    this.users = this.users$;
    this.limits =
      options === false
        ? { maxUsers: SEEN_DEFAULTS.maxUsers, ttlMs: 0 }
        : { ...SEEN_DEFAULTS, ...definedOnly(options) };
  }

  /**
   * Nouvel état du maillage : `users` et `nodes` du nœud. Vrai si un utilisateur vient d'acquérir
   * la confiance (`trusted`) : le carnet mérite d'être rangé.
   */
  observe(users: Record<string, UserEntry>, nodes: Record<string, NodeEntry>): boolean {
    this.last = { users, nodes };
    const at = this.now();
    const self = this.self();
    const direct = new Set<string>();
    for (const node of Object.values(nodes)) {
      if (node.state === "connected") direct.add(node.userId);
    }
    const online = new Set<string>();
    let gained = false;
    for (const entry of Object.values(users)) {
      if (entry.userId === self) continue;
      online.add(entry.userId);
      const record = this.records.get(entry.userId);
      if (!record) {
        this.records.set(entry.userId, {
          profile: entry.profile,
          lastSeen: at,
          direct: direct.has(entry.userId),
          ...(entry.trusted && { trusted: true }),
        });
        gained ||= entry.trusted === true;
        continue;
      }
      if (entry.trusted && !record.trusted) {
        record.trusted = true;
        gained = true;
      }
      if (entry.profile.issuedAt > record.profile.issuedAt) record.profile = entry.profile;
      record.lastSeen = at;
      record.direct ||= direct.has(entry.userId);
    }
    // Partis depuis la mise à jour précédente : vus en ligne jusqu'à maintenant.
    for (const userId of this.online) {
      const record = this.records.get(userId);
      if (record && !online.has(userId)) record.lastSeen = at;
    }
    this.online = online;
    this.prune(at);
    this.publish();
    return gained;
  }

  /** Les utilisateurs dont la confiance est acquise, pour `setKnownUsers`. */
  trusted(): string[] {
    return [...this.records].filter(([, record]) => record.trusted).map(([userId]) => userId);
  }

  /** Oublie un utilisateur, ou tout le carnet. Un utilisateur en ligne y revient aussitôt. */
  forget(userId?: string): void {
    if (userId === undefined) this.records.clear();
    else this.records.delete(userId);
    this.online = new Set();
    this.observe(this.last.users, this.last.nodes);
  }

  /**
   * Reprend des enregistrements rangés, **déjà vérifiés** (`verifyProfile`). Ce que le carnet sait
   * déjà l'emporte s'il est plus récent : profil d'`issuedAt` supérieur, `lastSeen` le plus tard.
   */
  restore(records: SeenRecord[]): void {
    for (const saved of records) {
      const userId = saved.profile.userId;
      if (userId === this.self()) continue;
      const record = this.records.get(userId);
      if (!record) {
        this.records.set(userId, { ...saved });
        continue;
      }
      if (saved.profile.issuedAt > record.profile.issuedAt) record.profile = saved.profile;
      if (!this.online.has(userId)) record.lastSeen = Math.max(record.lastSeen, saved.lastSeen);
      record.direct ||= saved.direct;
      if (saved.trusted) record.trusted = true;
    }
    this.prune(this.now());
    this.publish();
  }

  /** Délai au-delà duquel un utilisateur pas revu est oublié (0 : carnet coupé). */
  get ttlMs(): number {
    return this.limits.ttlMs;
  }

  /** Les enregistrements, du plus récemment vu au plus ancien (pour les ranger). */
  snapshot(): SeenRecord[] {
    return [...this.records.values()].sort((a, b) => b.lastSeen - a.lastSeen);
  }

  private prune(at: number): void {
    for (const [userId, record] of this.records) {
      if (!this.online.has(userId) && at - record.lastSeen >= this.limits.ttlMs) {
        this.records.delete(userId);
      }
    }
    const excess = this.records.size - this.limits.maxUsers;
    if (excess <= 0) return;
    const evictable = [...this.records]
      .filter(([userId]) => !this.online.has(userId))
      .sort(([, a], [, b]) => Number(a.direct) - Number(b.direct) || a.lastSeen - b.lastSeen);
    for (const [userId] of evictable.slice(0, excess)) this.records.delete(userId);
  }

  private publish(): void {
    const users = [...this.records].map(([userId, record]) => ({
      userId,
      profile: record.profile.metadata,
      online: this.online.has(userId),
      lastSeen: record.lastSeen,
    }));
    users.sort(
      (a, b) =>
        Number(b.online) - Number(a.online) ||
        b.lastSeen - a.lastSeen ||
        a.userId.localeCompare(b.userId),
    );
    // Le `lastSeen` d'un utilisateur en ligne avance à chaque mise à jour : seul un changement
    // d'état, de profil ou de départ mérite une émission.
    const signature = users
      .map(({ userId, online }) => {
        const record = this.records.get(userId) as SeenRecord;
        return `${userId}:${online ? "on" : record.lastSeen}:${record.profile.issuedAt}`;
      })
      .join("|");
    if (signature === this.signature) return;
    this.signature = signature;
    this.users$.next(users);
  }
}

function definedOnly<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(value).filter(([, field]) => field !== undefined),
  ) as Partial<T>;
}
