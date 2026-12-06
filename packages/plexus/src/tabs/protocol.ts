import type { SubscriptionInterface } from "@efficimo/observable";
import {
  PlexusIdentityError,
  PlexusInviteError,
  PlexusNoRouteError,
  PlexusRateLimitError,
  PlexusRemoteError,
  PlexusStateError,
  PlexusTimeoutError,
} from "../errors.js";
import type { PlexusUser, UserSummary } from "../identity/user.js";
import type { ReadonlyObservableValue } from "../observable.js";
import type { TypeRate } from "../rate/limits.js";
import type { Capacity, MessageRoute, NodeEntry, Stamps, UserEntry } from "../types.js";

/** Un type traité par un onglet : seul ou non, et sa limite de débit propre (`handle`). */
export interface HandlerDeclaration {
  exclusive: boolean;
  rate?: TypeRate;
}

/** À qui répond un handler, hors `mesh.handle` (tous) : un nœud, ou les nœuds d'un utilisateur. */
export type HandlerScope = { node: string } | { user: string };

/** Séparateur de la clé d'un handler : interdit dans un type. */
export const SCOPE_SEPARATOR = "\u0000";

/**
 * Clé d'un handler dans les registres (`Mesh`, entre onglets) : le type seul pour tous, suivi de
 * la portée sinon.
 */
export function handlerKey(type: string, scope?: HandlerScope): string {
  if (!scope) return type;
  const [kind, id] = "node" in scope ? ["node", scope.node] : ["user", scope.user];
  return `${type}${SCOPE_SEPARATOR}${kind}:${id}`;
}

/** Clés à essayer pour une requête, de la plus précise à la plus large : nœud, utilisateur, tous. */
export function handlerKeys(type: string, nodeId: string, userId?: string): string[] {
  return [
    handlerKey(type, { node: nodeId }),
    ...(userId ? [handlerKey(type, { user: userId })] : []),
    type,
  ];
}

/** Rôle d'un onglet : il porte le nœud du navigateur (`gateway`), ou passe par lui. */
export type TabRole = "gateway" | "satellite";

/** Ce que la façade d'un onglet dit au gateway, et apprend de lui. */
export interface TabLink {
  readonly role: ReadonlyObservableValue<TabRole>;
  /**
   * Déclare que cet onglet traite les requêtes de `key` (`handlerKey` : type et portée). Lève
   * `PlexusStateError` si un autre onglet la traite déjà et que l'un des deux la veut seul
   * (`exclusive`).
   */
  register(key: string, options: HandlerDeclaration): SubscriptionInterface;
  /** Une invitation créée dans cet onglet : sa présentation lui sera remise. */
  claimInvite(secret: string, expiresAt: number): void;
}

/** Erreur passée d'un onglet à l'autre (le clonage perd les classes). */
export interface WireError {
  name: string;
  message: string;
  requestId?: string;
  payload?: unknown;
  nodeId?: string;
  retryAfter?: number;
}

export function toWireError(error: unknown): WireError {
  if (!(error instanceof Error)) return { name: "Error", message: String(error) };
  const { requestId, payload, nodeId, retryAfter } = error as Partial<WireError>;
  return { name: error.name, message: error.message, requestId, payload, nodeId, retryAfter };
}

export function fromWireError(wire: WireError): Error {
  let error: Error;
  switch (wire.name) {
    case "PlexusRemoteError":
      error = new PlexusRemoteError(wire.requestId ?? "", wire.payload);
      break;
    case "PlexusTimeoutError":
      error = new PlexusTimeoutError(wire.requestId ?? "", 0);
      break;
    case "PlexusNoRouteError":
      error = new PlexusNoRouteError(wire.nodeId ?? "");
      break;
    case "PlexusRateLimitError":
      error = new PlexusRateLimitError(wire.retryAfter ?? 0, wire.message);
      break;
    case "PlexusStateError":
      error = new PlexusStateError(wire.message);
      break;
    case "PlexusIdentityError":
      error = new PlexusIdentityError(wire.message);
      break;
    case "PlexusInviteError":
      error = new PlexusInviteError(wire.message);
      break;
    default:
      error = new Error(wire.message);
      error.name = wire.name;
  }
  error.message = wire.message;
  return error;
}

/**
 * Onglets qui traitent chaque clé de handler (`handlerKey` : type et portée), du plus ancien au
 * plus récent ; `exclusive` si l'un d'eux le veut seul.
 */
export type HandlerRegistry = Record<string, { tabs: string[]; exclusive: boolean }>;

/** Instantané du nœud, envoyé à un satellite qui arrive. */
export interface NodeSnapshot {
  nodeId: string;
  /** L'onglet qui porte le nœud : son verrou dit aux satellites quand il disparaît. */
  tabId: string;
  user: PlexusUser;
  nodes: Record<string, NodeEntry>;
  users: Record<string, UserEntry>;
  capacity: Capacity;
  /** Où le gateway garde ses clés (`StorageModes`). */
  storage: { user: string; node: string };
  handlers: HandlerRegistry;
}

export interface RequestEvent {
  stamps: Stamps;
  body: unknown;
  user?: UserSummary;
  route: MessageRoute;
}

export type Operation =
  | "send"
  | "broadcast"
  | "request"
  | "updateProfile"
  | "refreshRates"
  | "createOffer"
  | "acceptSignal"
  | "cancelOffer";

/** Satellite → gateway. */
export type SatelliteFrame =
  | { kind: "hello"; from: string; startedAt: number }
  | { kind: "handlers"; from: string; types: ({ type: string } & HandlerDeclaration)[] }
  | { kind: "invite"; from: string; secret: string; expiresAt: number }
  | { kind: "op"; from: string; id: string; op: Operation; args: unknown }
  | { kind: "reply"; from: string; id: string; ok: boolean; body: unknown }
  | { kind: "bye"; from: string };

/** Gateway → satellites (`to` : un seul onglet). */
export type GatewayFrame =
  | { kind: "state"; to: string; snapshot: NodeSnapshot }
  | { kind: "nodes"; value: Record<string, NodeEntry> }
  | { kind: "users"; value: Record<string, UserEntry> }
  | { kind: "capacity"; value: Capacity }
  | { kind: "user"; value: PlexusUser }
  | { kind: "handlers"; value: HandlerRegistry }
  | { kind: "event"; name: EventName; payload: unknown }
  | { kind: "request"; to: string; id: string; event: RequestEvent }
  | { kind: "result"; to: string; id: string; ok: true; value: unknown }
  | { kind: "result"; to: string; id: string; ok: false; error: WireError }
  | { kind: "refused"; to: string; type: string; reason: string };

export type EventName = "message" | "response" | "dropped" | "violation" | "error" | "session";

export function isFrame<T extends { kind: string }>(value: unknown): value is T {
  return typeof (value as { kind?: unknown } | null)?.kind === "string";
}
