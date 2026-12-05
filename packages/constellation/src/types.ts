import type { NodeEntry, Plexus } from "@efficimo/plexus";

export interface ConstellationGraphProps {
  node: Plexus;
  width?: number;
  height?: number;
  className?: string;
}

export interface NodeCardProps {
  entry: NodeEntry;
  className?: string;
}

export interface MessageLogProps {
  node: Plexus;
  maxEntries?: number;
  className?: string;
}
