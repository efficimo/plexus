import { useState, useEffect } from "react";
import type { Plexus, NodeEntry } from "@efficimo/plexus";

export function useNodes(plexus: Plexus): Record<string, NodeEntry> {
  const [nodes, setNodes] = useState<Record<string, NodeEntry>>({});

  useEffect(() => {
    const sub = plexus.nodes.subscribe(setNodes);
    return () => sub.unsubscribe();
  }, [plexus]);

  return nodes;
}
