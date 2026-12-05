import type { PeerState, UserMetadata } from "@efficimo/plexus";
import type { NodeCardProps } from "./types.js";

const STATE_LABELS: Record<PeerState, string> = {
  connecting: "connexion…",
  connected: "connecté",
  routed: "relayé",
};

/** Nom publié dans le profil signé, à défaut le début du `userId`. */
export function displayName(userId: string, metadata: UserMetadata): string {
  return typeof metadata.name === "string" && metadata.name ? metadata.name : userId.slice(0, 8);
}

export function NodeCard({ entry, viaLabel, className }: NodeCardProps) {
  return (
    <div className={className} data-state={entry.state}>
      <strong title={`Utilisateur ${entry.userId}`}>
        {displayName(entry.userId, entry.metadata)}
      </strong>{" "}
      <code title="Nœud">{entry.nodeId.slice(0, 8)}</code> <span>{STATE_LABELS[entry.state]}</span>{" "}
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
