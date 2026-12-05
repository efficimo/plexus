import type { NodeCardProps } from "./types.js";

export function NodeCard({ entry, className }: NodeCardProps) {
  return (
    <div className={className} data-state={entry.state}>
      <strong>{entry.userId}</strong> <code>{entry.nodeId.slice(0, 8)}</code>{" "}
      <span>{entry.state === "connected" ? "connecté" : "connexion…"}</span>{" "}
      <span>
        {entry.distance} saut{entry.distance > 1 ? "s" : ""}
      </span>
    </div>
  );
}
