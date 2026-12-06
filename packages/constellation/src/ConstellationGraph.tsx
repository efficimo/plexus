import { useCapacity } from "./hooks/useCapacity.js";
import { useObservableValue } from "./hooks/useObservableValue.js";
import { usePeers } from "./hooks/usePeers.js";
import { useUsers } from "./hooks/useUsers.js";
import { displayName, NodeCard } from "./NodeCard.js";
import type { ConstellationGraphProps } from "./types.js";

export function ConstellationGraph({ mesh, className }: ConstellationGraphProps) {
  const peers = usePeers(mesh);
  const users = useUsers(mesh);
  const capacity = useCapacity(mesh);
  const profile = useObservableValue(mesh.me.user.profile);
  // Le relais d'un nœud joint indirectement : détail de routage, lu sur le `Plexus` sous-jacent.
  const routes = useObservableValue(mesh.plexus.nodes);
  const viaLabel = (nodeId: string): string | undefined => {
    const via = routes[nodeId]?.via;
    if (!via) return undefined;
    const relay = routes[via];
    return relay ? displayName(relay.userId, relay.metadata) : via.slice(0, 8);
  };

  return (
    <section className={className}>
      <header>
        <span>
          {displayName(mesh.me.user.userId, profile)} (<code>{mesh.me.nodeId.slice(0, 8)}</code>)
        </span>{" "}
        —{" "}
        <span>
          {users.length} utilisateur{users.length !== 1 ? "s" : ""}, {peers.length} nœud
          {peers.length !== 1 ? "s" : ""}
        </span>{" "}
        —{" "}
        <span>
          {capacity.freeSlots}/{capacity.maxDirect} slots libres
        </span>
      </header>
      {/* TODO: remplacer par un graphe force-directed */}
      <ul>
        {peers.map((peer) => (
          <li key={peer.nodeId}>
            <NodeCard peer={peer} viaLabel={viaLabel(peer.nodeId)} />
          </li>
        ))}
      </ul>
    </section>
  );
}
