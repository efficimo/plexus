import type { NodeEntry, Plexus } from "@efficimo/plexus";
import { useObservableValue } from "./useObservableValue.js";

export function useNodes(plexus: Plexus): Record<string, NodeEntry> {
  return useObservableValue(plexus.nodes);
}
