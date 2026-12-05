import type { Capacity, Plexus } from "@efficimo/plexus";
import { useObservableValue } from "./useObservableValue.js";

export function useCapacity(plexus: Plexus): Capacity {
  return useObservableValue(plexus.capacity);
}
