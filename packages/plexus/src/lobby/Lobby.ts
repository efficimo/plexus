import type * as z from "zod/mini";
import type { ReadonlyObservable } from "../observable.js";
import type { PresenceEntrySchema, SignalMessageSchema } from "../wire.js";

/** Présence d'un nœud dans le lobby (voir `PresenceEntrySchema`). */
export type PresenceEntry = z.infer<typeof PresenceEntrySchema>;

/** Message de signalisation WebRTC adressé d'un nœud à un autre (voir `SignalMessageSchema`). */
export type SignalMessage = z.infer<typeof SignalMessageSchema>;

/** Un signal qui désigne son destinataire : le seul que portent le lobby et le maillage. */
export type AddressedSignal = SignalMessage & { to: string };

/** Rythme auquel un nœud sollicite son lobby. */
export interface LobbyIntervals {
  /** Rafraîchissement de la présence (défaut : 20 s, sous le TTL du lobby). */
  announceIntervalMs: number;
  /** Recherche de nouveaux pairs (défaut : 3 s). */
  discoveryIntervalMs: number;
  /** Relève des signaux WebRTC adressés au nœud (défaut : 1 s). */
  signalPollIntervalMs: number;
}

export const DEFAULT_LOBBY_INTERVALS: LobbyIntervals = {
  announceIntervalMs: 20_000,
  discoveryIntervalMs: 3_000,
  signalPollIntervalMs: 1_000,
};

/**
 * Lobby partagé servant à l'amorçage : présence des nœuds et boîte aux lettres de signalisation.
 * Une fois connecté au maillage, un nœud n'en a plus besoin que pour découvrir de nouveaux pairs.
 * Le lobby n'est pas de confiance : présences et signaux sont signés et vérifiés par les nœuds.
 */
export interface Lobby {
  /** Publie ou rafraîchit la présence du nœud. Le lobby l'oublie si elle n'est pas rafraîchie. */
  announce(entry: PresenceEntry): Promise<void>;
  withdraw(nodeId: string): Promise<void>;
  list(): Promise<PresenceEntry[]>;
  signal(message: AddressedSignal): Promise<void>;
  /** Retourne puis supprime, en une seule opération, les signaux adressés à `nodeId`. */
  drainSignals(nodeId: string): Promise<SignalMessage[]>;
  /** Rythme propre à ce lobby ; les valeurs absentes prennent `DEFAULT_LOBBY_INTERVALS`. */
  readonly intervals?: Partial<LobbyIntervals>;
  /** Erreurs non fatales (un des lobbys d'un `MultiLobby` injoignable…), relayées par `onError`. */
  readonly errors?: ReadonlyObservable<unknown>;
}

/** Options communes aux fabriques de lobby. */
export type LobbyOptions = Partial<LobbyIntervals>;
