import type { NodeCardProps } from "./types.js";

export function NodeCard({ entry, className }: NodeCardProps) {
  const isLocal = entry.local;
  const { connection } = entry;
  const isDirect = connection.type === "direct";
  const state = connection.type === "direct" ? connection.state : connection.type;

  return (
    <div className={className} data-state={state}>
      <span title={isLocal ? "Nœud local" : "Nœud distant"}>{isLocal ? "🏠" : "🌐"}</span>
      <strong>{entry.userId}</strong>
      <span>{entry.nodeId.slice(0, 8)}</span>
      <span>{state}</span>
      {isDirect && <span>{entry.latency}ms</span>}
      <span>
        {entry.distance} saut{entry.distance > 1 ? "s" : ""}
      </span>
      <span>{entry.freeSlots} slots libres</span>
    </div>
  );
}
