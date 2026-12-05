import type { NodeEntry, Plexus } from "@efficimo/plexus";
import { useEffect, useState } from "react";

export function useNodes(plexus: Plexus): Record<string, NodeEntry> {
  const [nodes, setNodes] = useState<Record<string, NodeEntry>>({});

  useEffect(() => {
    const sub = plexus.nodes.subscribe(setNodes);
    return () => sub.unsubscribe();
  }, [plexus]);

  return nodes;
}
