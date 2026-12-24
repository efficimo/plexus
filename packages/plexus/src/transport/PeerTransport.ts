import type { ReadonlyObservable } from "../observable.js";

/** Lien bidirectionnel établi avec un pair. */
export interface PeerLink {
  /** Le pair, s'il était connu à la création du lien. */
  readonly remoteId?: string;
  /** Lève une erreur si le lien n'est plus ouvert. */
  send(data: string): void;
  /** Idempotent ; émet `onClose` une seule fois. */
  close(): void;
  readonly onMessage: ReadonlyObservable<string>;
  readonly onClose: ReadonlyObservable<void>;
}

/**
 * Côté initiateur : l'offre à transmettre, puis l'application de la réponse. Le pair n'est connu
 * qu'à la réponse (une offre peut être faite au porteur).
 */
export interface PendingOffer {
  readonly sdp: string;
  /** `remoteId` : absent si la réponse ne dit pas de qui elle vient (invitation minimale). */
  complete(answerSdp: string, remoteId?: string): Promise<PeerLink>;
  cancel(): void;
}

/** Côté répondant : la réponse à transmettre, et le lien qui s'ouvrira. */
export interface PendingAnswer {
  readonly sdp: string;
  readonly link: Promise<PeerLink>;
  cancel(): void;
}

/** Fabrique de liens directs. `WebRtcTransport` en production, `MemoryTransport` en test. */
export interface PeerTransport {
  /** `remoteId` : le pair visé, s'il est déjà connu. */
  createOffer(remoteId?: string): Promise<PendingOffer>;
  /** `remoteId` : absent si l'offre ne dit pas de qui elle vient (invitation minimale). */
  acceptOffer(remoteId: string | undefined, offerSdp: string): Promise<PendingAnswer>;
}
