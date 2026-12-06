import type { Plexus } from "../Plexus.js";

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
>;
