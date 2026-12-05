import type { Plexus } from "@efficimo/plexus";
import { useEffect, useState } from "react";

export function useCapacity(plexus: Plexus): { freeSlots: number; publishing: boolean } {
  const [capacity, setCapacity] = useState({ freeSlots: 0, publishing: false });

  useEffect(() => {
    const sub = plexus.capacity.subscribe(setCapacity);
    return () => sub.unsubscribe();
  }, [plexus]);

  return capacity;
}
