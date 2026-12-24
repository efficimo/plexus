import { Observable } from "@efficimo/observable";
import type { PublicKeyJwk } from "../identity/PlexusIdentity.js";
import type { PlexusUser } from "../identity/user.js";
import type { AddressedSignal, Lobby } from "../lobby/Lobby.js";
import type { ReadonlyObservable } from "../observable.js";

/**
 * Ce qui achemine les signaux (offre, réponse, refus) d'un nœud à l'autre : le lobby ou le
 * maillage. L'application a le sien (`AppCarrier`), aux formats différents. Les signaux sont signés : un porteur n'est pas de confiance, il
 * peut seulement se taire. Une session répond toujours par le porteur qui lui a apporté l'offre.
 */
export interface SignalCarrier {
  readonly name: "lobby" | "mesh";
  send(message: AddressedSignal): Promise<void>;
  /** Signaux reçus, non vérifiés : `Plexus` les valide et les authentifie. */
  readonly incoming: ReadonlyObservable<unknown>;
}

/** Le lobby comme porteur : sa boîte aux lettres, relevée à chaque `signalPollIntervalMs`. */
export class LobbyCarrier implements SignalCarrier {
  readonly name = "lobby";
  readonly incoming: ReadonlyObservable<unknown>;
  private readonly incoming$ = new Observable<unknown>();

  constructor(
    private readonly lobby: Lobby,
    private readonly nodeId: string,
  ) {
    this.incoming = this.incoming$;
  }

  send(message: AddressedSignal): Promise<void> {
    return this.lobby.signal(message);
  }

  /** Relève les signaux adressés au nœud et les publie sur `incoming`. */
  async poll(): Promise<void> {
    const messages: unknown[] = await this.lobby.drainSignals(this.nodeId);
    for (const message of messages) this.incoming$.next(message);
  }
}

/**
 * Le maillage comme porteur : un message adressé `plexus:signal`, chiffré de bout en bout. Les
 * relais ne voient pas le SDP, donc pas les adresses des candidats.
 */
export class MeshCarrier implements SignalCarrier {
  readonly name = "mesh";
  readonly incoming: ReadonlyObservable<unknown>;
  private readonly incoming$ = new Observable<unknown>();

  constructor(private readonly emit: (message: AddressedSignal) => Promise<void>) {
    this.incoming = this.incoming$;
  }

  send(message: AddressedSignal): Promise<void> {
    return this.emit(message);
  }

  /** Un signal reçu par le maillage, d'un émetteur déjà vérifié (`stamps.from`). */
  receive(message: unknown): void {
    this.incoming$.next(message);
  }
}

/**
 * L'application comme porteur, pour une seule offre : elle la remet (`Plexus.acceptSignal`) et
 * reçoit en retour la réponse à acheminer, déjà encodée, ou l'échec.
 */
export class AppCarrier {
  readonly name = "app";
  /** La réponse à remettre à l'auteur de l'offre. */
  readonly reply: Promise<Uint8Array>;
  private resolve!: (signal: Uint8Array) => void;
  private reject!: (error: Error) => void;

  constructor() {
    this.reply = new Promise((resolve, reject) => {
      this.resolve = resolve;
      this.reject = reject;
    });
    // L'échec est lu par `acceptSignal` ; s'il arrive après la réponse, il n'est lu par personne.
    this.reply.catch(() => {});
  }

  answer(signal: Uint8Array): void {
    this.resolve(signal);
  }

  /** La session a pris fin : sans réponse, `reply` échoue avec cette raison. */
  close(reason: string): void {
    this.reject(new Error(reason));
  }
}

/**
 * Un nœud à qui proposer un lien, quelle que soit la source qui l'a fait connaître (présence du
 * lobby, annonce de route). Sa clé et son utilisateur ont été vérifiés par la source.
 */
export interface Candidate {
  nodeId: string;
  /** Connue par sa présence ; sinon apprise de sa réponse. */
  instanceId?: string;
  publicKey: PublicKeyJwk;
  user: PlexusUser;
  /** Connexions directes qu'il peut encore accepter, s'il l'a dit. */
  freeSlots?: number;
  /** Par où lui proposer un lien. */
  carrier: SignalCarrier;
}
