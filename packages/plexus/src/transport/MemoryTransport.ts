import { DeferredPromise } from "@efficimo/deferred-promise";
import { Observable } from "@efficimo/observable";
import type { PeerLink, PeerTransport, PendingAnswer, PendingOffer } from "./PeerTransport.js";

class MemoryLink implements PeerLink {
  readonly onMessage = new Observable<string>();
  readonly onClose = new Observable<void>();
  peer?: MemoryLink;
  private closed = false;

  constructor(readonly remoteId: string | undefined) {}

  send(data: string): void {
    if (this.closed) throw new Error(`Link to ${this.remoteId} is closed`);
    const peer = this.peer;
    // Livraison asynchrone, comme un vrai DataChannel.
    setTimeout(() => {
      if (peer && !peer.closed) peer.onMessage.next(data);
    }, 0);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.onClose.next();
    this.peer?.close();
  }
}

interface MemorySession {
  offerer: string;
  /** Absent : offre au porteur, fixé par le premier qui l'accepte. */
  answerer?: string;
  answererLink?: DeferredPromise<PeerLink>;
}

/** Réseau simulé partagé par les `MemoryTransport` d'un même test. */
export class MemoryNetwork {
  readonly sessions = new Map<string, MemorySession>();
  /** Si vrai, les offres ne sont jamais acceptées : simule un pair injoignable. */
  unreachable = new Set<string>();
}

/** Transport en mémoire : le « SDP » est un jeton qui identifie la session dans le `MemoryNetwork`. */
export class MemoryTransport implements PeerTransport {
  constructor(
    private readonly network: MemoryNetwork,
    private readonly localId: string,
  ) {}

  async createOffer(remoteId?: string): Promise<PendingOffer> {
    const token = crypto.randomUUID();
    this.network.sessions.set(token, { offerer: this.localId, answerer: remoteId });
    return {
      sdp: token,
      complete: async (answerSdp, remoteId) => {
        const session = this.network.sessions.get(answerSdp);
        const expected = remoteId === undefined || session?.answerer === remoteId;
        if (answerSdp !== token || !session?.answererLink || !expected) {
          throw new Error("Unknown memory session");
        }
        this.network.sessions.delete(token);
        const mine = new MemoryLink(remoteId);
        const theirs = new MemoryLink(this.localId);
        mine.peer = theirs;
        theirs.peer = mine;
        session.answererLink.resolve(theirs);
        return mine;
      },
      cancel: () => {
        this.network.sessions.get(token)?.answererLink?.reject(new Error("Offer cancelled"));
        this.network.sessions.delete(token);
      },
    };
  }

  async acceptOffer(remoteId: string | undefined, offerSdp: string): Promise<PendingAnswer> {
    const session = this.network.sessions.get(offerSdp);
    const answerer = session?.answerer ?? this.localId;
    const expected = remoteId === undefined || session?.offerer === remoteId;
    if (!session || !expected || answerer !== this.localId) {
      throw new Error("Unknown memory session");
    }
    session.answerer = answerer;
    const link = new DeferredPromise<PeerLink>();
    // Une annulation sans consommateur ne doit pas lever d'« unhandled rejection ».
    link.catch(() => {});
    if (!this.network.unreachable.has(this.localId)) {
      session.answererLink = link;
    }
    return {
      sdp: offerSdp,
      link,
      cancel: () => link.reject(new Error("Answer cancelled")),
    };
  }
}
