import type { PeerStatus, UserMetadata } from "@efficimo/plexus";
import { useObservableValue } from "./hooks/useObservableValue.js";
import type { NodeCardProps } from "./types.js";

const STATE_LABELS: Record<PeerStatus, string> = {
  connecting: "connexion…",
  connected: "connecté",
  routed: "relayé",
  gone: "parti",
};

/** Nom publié dans le profil signé, à défaut le début du `userId`. */
export function displayName(userId: string, metadata: UserMetadata): string {
  return typeof metadata.name === "string" && metadata.name ? metadata.name : userId.slice(0, 8);
}

export function NodeCard({ peer, viaLabel, className }: NodeCardProps) {
  const state = useObservableValue(peer.state);
  const distance = useObservableValue(peer.distance);
  const profile = useObservableValue(peer.user.profile);
  return (
    <div className={className} data-state={state}>
      <strong title={`Utilisateur ${peer.user.userId}`}>
        {displayName(peer.user.userId, profile)}
      </strong>{" "}
      <code title="Nœud">{peer.nodeId.slice(0, 8)}</code> <span>{STATE_LABELS[state]}</span>{" "}
      <span>
        {distance} saut{distance > 1 ? "s" : ""}
      </span>
      {viaLabel && (
        <>
          {" "}
          <span>via {viaLabel}</span>
        </>
      )}
    </div>
  );
}
