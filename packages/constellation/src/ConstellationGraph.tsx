import { useCapacity } from "./hooks/useCapacity.js";
import { useNodes } from "./hooks/useNodes.js";
import { useUsers } from "./hooks/useUsers.js";
import { displayName, NodeCard } from "./NodeCard.js";
import type { ConstellationGraphProps } from "./types.js";

export function ConstellationGraph({ node, className }: ConstellationGraphProps) {
  const nodes = useNodes(node);
  const users = useUsers(node);
  const userCount = Object.keys(users).length;
  const capacity = useCapacity(node);
  const entries = Object.values(nodes).sort((a, b) => a.nodeId.localeCompare(b.nodeId));

  return (
    <section className={className}>
      <header>
        <span>
          {displayName(node.userId, node.user.profile.metadata)} (
          <code>{node.nodeId.slice(0, 8)}</code>)
        </span>{" "}
        —{" "}
        <span>
          {userCount} utilisateur{userCount !== 1 ? "s" : ""}, {entries.length} nœud
          {entries.length !== 1 ? "s" : ""}
        </span>{" "}
        —{" "}
        <span>
          {capacity.freeSlots}/{capacity.maxDirect} slots libres
        </span>
      </header>
      {/* TODO: remplacer par un graphe force-directed */}
      <ul>
        {entries.map((entry) => (
          <li key={entry.nodeId}>
            <NodeCard
              entry={entry}
              viaLabel={
                entry.via && nodes[entry.via]
                  ? displayName(nodes[entry.via].userId, nodes[entry.via].metadata)
                  : undefined
              }
            />
          </li>
        ))}
      </ul>
    </section>
  );
}
