import type { Plexus, UserEntry } from "@efficimo/plexus";
import { useObservableValue } from "./useObservableValue.js";

/** Utilisateurs connus du maillage, avec leurs nœuds et leurs métadonnées signées. */
export function useUsers(plexus: Plexus): Record<string, UserEntry> {
  return useObservableValue(plexus.users);
}
