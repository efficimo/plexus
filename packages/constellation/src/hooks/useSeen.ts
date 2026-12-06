import type { Mesh, SeenUser } from "@efficimo/plexus";
import { useObservableValue } from "./useObservableValue.js";

/** Utilisateurs connus, en ligne ou non : ceux en ligne d'abord, puis du plus récemment vu. */
export function useSeen(mesh: Mesh): SeenUser[] {
  return useObservableValue(mesh.seen);
}
