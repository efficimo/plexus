import { useCapacity } from "./hooks/useCapacity.js";
import { useNodes } from "./hooks/useNodes.js";
import { NodeCard } from "./NodeCard.js";
import type { ConstellationGraphProps } from "./types.js";

export function ConstellationGraph({ node, className }: ConstellationGraphProps) {
  const nodes = useNodes(node);
  const capacity = useCapacity(node);
  const entries = Object.values(nodes);

  return (
    <section className={className}>
      <header>
        <span>
          {entries.length} nœud{entries.length !== 1 ? "s" : ""}
        </span>
        <span>{capacity.freeSlots} slots libres</span>
        {capacity.publishing && <span>publié dans le lobby</span>}
      </header>
      {/* TODO: remplacer par un graphe force-directed (D3 ou similar) */}
      <ul>
        {entries.map((entry) => (
          <li key={entry.nodeId}>
            <NodeCard entry={entry} />
          </li>
        ))}
      </ul>
    </section>
  );
}
