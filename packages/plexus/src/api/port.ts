import type { Plexus } from "../Plexus.js";
import type { TypeRate } from "../rate/limits.js";

/**
 * Ce dont la façade (`Mesh`, poignées, appareils) a besoin d'un nœud. `Plexus` le fournit
 * directement ; un onglet qui passe par le nœud d'un autre onglet le fournira par un proxy.
 */
export type MeshPort = Pick<
  Plexus,
  | "nodeId"
  | "userId"
  | "user"
  | "nodes"
  | "users"
  | "capacity"
  | "onMessageReceived"
  | "onRequest"
  | "onResponse"
  | "onRouteViolation"
  | "onMessageDropped"
  | "onError"
  | "updateProfile"
  | "send"
  | "broadcast"
  | "request"
  | "join"
  | "leave"
> & {
  /** Limites propres des types traités par ce nœud (`handle(…, { rate })`). Absent : ignorées. */
  setTypeRates?(rates: Record<string, TypeRate>): void;
  /** Oublie les surcharges de `rate.for` (`Plexus.refreshRates`). Absent : sans effet. */
  refreshRates?(userId?: string): void | Promise<void>;
  /** Utilisateurs de confiance rangés par le carnet (`Plexus.setKnownUsers`). Absent : ignorés. */
  setKnownUsers?(userIds: string[]): void;
};
