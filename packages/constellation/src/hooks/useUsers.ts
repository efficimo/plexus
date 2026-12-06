import type { Mesh, User } from "@efficimo/plexus";
import { useObservableValue } from "./useObservableValue.js";

/** Utilisateurs connus du maillage, le mien d'abord. */
export function useUsers(mesh: Mesh): User[] {
  return useObservableValue(mesh.users);
}
