import { useState, useEffect } from "react";
import type { Plexus } from "@efficimo/plexus";

export function useCapacity(plexus: Plexus): { freeSlots: number; publishing: boolean } {
  const [capacity, setCapacity] = useState({ freeSlots: 0, publishing: false });

  useEffect(() => {
    const sub = plexus.capacity.subscribe(setCapacity);
    return () => sub.unsubscribe();
  }, [plexus]);

  return capacity;
}
