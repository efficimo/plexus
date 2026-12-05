import type * as z from "zod/mini";
import type { PresenceEntrySchema, SignalMessageSchema } from "../wire.js";

/** Présence d'un nœud dans le lobby (voir `PresenceEntrySchema`). */
export type PresenceEntry = z.infer<typeof PresenceEntrySchema>;

/** Message de signalisation WebRTC adressé d'un nœud à un autre (voir `SignalMessageSchema`). */
export type SignalMessage = z.infer<typeof SignalMessageSchema>;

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
