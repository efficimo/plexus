import type { PublicKeyJwk } from "../identity/PlexusIdentity.js";
import type { PlexusUser } from "../identity/user.js";

/** Présence d'un nœud dans le lobby : ce qu'il faut savoir pour lui proposer une connexion. */
export interface PresenceEntry {
  nodeId: string;
  /**
   * Identifiant de l'instance qui publie, renouvelé à chaque démarrage. Permet de reconnaître un
   * nœud revenu sous le même `nodeId` (onglet rechargé) alors que l'ancien lien n'est pas encore
   * détecté comme mort.
   */
  instanceId: string;
  /** Utilisateur du nœud : certificat et profil signés par la clé utilisateur. */
  user: PlexusUser;
  /** Connexions directes que le nœud peut encore accepter. */
  freeSlots: number;
  publishedAt: number;
  /** Clé publique du nœud : `nodeId` doit en être l'empreinte. */
  publicKey: PublicKeyJwk;
  /** Signature des champs ci-dessus par la clé du nœud. */
  signature: string;
}

/**
 * Message de signalisation WebRTC adressé d'un nœud à un autre.
 * Une offre ne sert qu'à une seule paire : `sessionId` relie l'offre à sa réponse.
 */
export interface SignalMessage {
  from: string;
  fromInstanceId: string;
  /** Utilisateur de l'émetteur, vérifié avant toute connexion (`acceptPeer`). */
  fromUser: PlexusUser;
  to: string;
  sessionId: string;
  kind: "offer" | "answer" | "reject";
  sdp?: string;
  sentAt: number;
  /** Clé publique de l'émetteur : `from` doit en être l'empreinte. */
  publicKey: PublicKeyJwk;
  /**
   * Signature par l'émetteur. Elle couvre le SDP, donc l'empreinte DTLS du canal WebRTC : un lobby
   * malveillant ne peut pas s'interposer entre deux nœuds.
   */
  signature: string;
}

/**
 * Lobby partagé servant à l'amorçage : présence des nœuds et boîte aux lettres de signalisation.
 * Une fois connecté au maillage, un nœud n'en a plus besoin que pour découvrir de nouveaux pairs.
 */
export interface BeaconProvider {
  /** Publie ou rafraîchit la présence du nœud. Le lobby l'oublie si elle n'est pas rafraîchie. */
  announce(entry: PresenceEntry): Promise<void>;
  withdraw(nodeId: string): Promise<void>;
  list(): Promise<PresenceEntry[]>;
  signal(message: SignalMessage): Promise<void>;
  /** Retourne puis supprime, en une seule opération, les signaux adressés à `nodeId`. */
  drainSignals(nodeId: string): Promise<SignalMessage[]>;
}
