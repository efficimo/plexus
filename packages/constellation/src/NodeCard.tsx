import type { PeerState } from "@efficimo/plexus";
import type { NodeCardProps } from "./types.js";

const STATE_LABELS: Record<PeerState, string> = {
  connecting: "connexion…",
  connected: "connecté",
  routed: "relayé",
};

export function NodeCard({ entry, viaLabel, className }: NodeCardProps) {
  return (
    <div className={className} data-state={entry.state}>
      <strong>{entry.userId}</strong> <code>{entry.nodeId.slice(0, 8)}</code>{" "}
      <span>{STATE_LABELS[entry.state]}</span>{" "}
      <span>
        {entry.distance} saut{entry.distance > 1 ? "s" : ""}
      </span>
      {entry.via && (
        <>
          {" "}
          <span>via {viaLabel ?? <code>{entry.via.slice(0, 8)}</code>}</span>
        </>
      )}
    </div>
  );
}
