import type { Mesh, Peer } from "@efficimo/plexus";
import { useObservableValue } from "./useObservableValue.js";

/** Pairs du maillage, triés par `nodeId`. La liste ne change qu'aux arrivées et départs. */
export function usePeers(mesh: Mesh): Peer[] {
  return useObservableValue(mesh.peers);
}
