import type { Mesh, Peer } from "@efficimo/plexus";

export interface ConstellationGraphProps {
  mesh: Mesh;
  className?: string;
}

export interface NodeCardProps {
  peer: Peer;
  /** Nom du relais par lequel passent les messages, pour un nœud joint par relais. */
  viaLabel?: string;
  className?: string;
}

export interface MessageLogProps {
  mesh: Mesh;
  maxEntries?: number;
  className?: string;
}

export interface UserListProps {
  mesh: Mesh;
  /** Nombre maximal d'utilisateurs affichés (défaut : tous ceux du carnet). */
  maxEntries?: number;
  className?: string;
}
