import type { Capacity, Mesh } from "@efficimo/plexus";
import { useObservableValue } from "./useObservableValue.js";

export function useCapacity(mesh: Mesh): Capacity {
  return useObservableValue(mesh.diagnostics.capacity);
}
