import type { NodeEntry, Plexus } from "@efficimo/plexus";

export interface ConstellationGraphProps {
  node: Plexus;
  className?: string;
}

export interface NodeCardProps {
  entry: NodeEntry;
  /** Nom du relais (`entry.via`) à afficher pour un nœud joint par relais. */
  viaLabel?: string;
  className?: string;
}

export interface MessageLogProps {
  node: Plexus;
  maxEntries?: number;
  className?: string;
}
