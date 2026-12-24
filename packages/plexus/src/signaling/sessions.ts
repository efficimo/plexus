import type { PublicKeyJwk } from "../identity/PlexusIdentity.js";
import type { PlexusUser } from "../identity/user.js";
import type { PeerLink, PendingAnswer, PendingOffer } from "../transport/PeerTransport.js";
import type { AppCarrier, SignalCarrier } from "./carrier.js";

/** Le pair d'une session, vérifié. */
export interface Remote {
  nodeId: string;
  /** Signée par le pair dans son offre ou sa réponse ; inconnue avant pour un candidat du maillage. */
  instanceId?: string;
  publicKey: PublicKeyJwk;
  user: PlexusUser;
}

/** Une tentative de connexion, de l'offre au lien ouvert. */
export interface Session {
  readonly sessionId: string;
  /** `offer` : ce nœud a fait l'offre ; `answer` : il y répond. */
  readonly role: "offer" | "answer";
  /** Le pair, s'il est connu (une offre au porteur ne le connaît qu'à la réponse : `bind`). */
  remote?: Remote;
  /** Par où viennent et partent les signaux de cette session. */
  readonly carrier: SignalCarrier | AppCarrier;
  readonly startedAt: number;
  /** Au-delà, la session échoue (`connection timed out`). */
  deadline: number;
  offer?: PendingOffer;
  answer?: PendingAnswer;
  /** Invitation minimale : le pair ne se présente qu'une fois le lien ouvert. */
  minimal?: {
    /** L'offre telle qu'elle a voyagé, une fois faite. */
    offer?: Uint8Array;
    /** Ce qui la désigne dans sa réponse (`offerTag`). */
    tag?: string;
    /** Une réponse est arrivée : l'offre ne sert qu'une fois. */
    answered?: boolean;
  };
  /** Lien ouvert en quarantaine, le temps des présentations. */
  link?: PeerLink;
}

/** Une session dont le pair est connu : elle occupe un emplacement direct. */
export type BoundSession = Session & { readonly remote: Remote };

/**
 * Les sessions en cours. Au plus une par pair connu. Seules les offres de ce nœud sont retrouvées
 * par `sessionId` : ce sont les seuls identifiants qu'il a tirés lui-même, qu'un pair ne peut pas
 * reprendre pour écraser une autre session.
 */
export class Sessions {
  private readonly current = new Set<Session>();
  private readonly offers = new Map<string, Session>();
  private readonly byNode = new Map<string, BoundSession>();

  /** Sessions dont le pair est connu, par `nodeId`. */
  get bound(): ReadonlyMap<string, BoundSession> {
    return this.byNode;
  }

  add(session: Session): void {
    this.current.add(session);
    if (session.role === "offer") this.offers.set(session.sessionId, session);
    if (session.remote) this.byNode.set(session.remote.nodeId, session as BoundSession);
  }

  /** Rattache une session au pair qui vient d'être connu : elle occupe alors un emplacement. */
  bind(session: Session, remote: Remote): BoundSession {
    if (!this.current.has(session) || session.remote) throw new Error("Session already bound");
    if (this.byNode.has(remote.nodeId)) throw new Error(`Already connecting to ${remote.nodeId}`);
    session.remote = remote;
    this.byNode.set(remote.nodeId, session as BoundSession);
    return session as BoundSession;
  }

  /** L'offre de ce nœud qui porte cet identifiant. */
  offer(sessionId: string): Session | undefined {
    return this.offers.get(sessionId);
  }

  forNode(nodeId: string): BoundSession | undefined {
    return this.byNode.get(nodeId);
  }

  /** Vrai tant que la session n'a été ni ouverte, ni abandonnée. */
  has(session: Session): boolean {
    return this.current.has(session);
  }

  delete(session: Session): boolean {
    if (!this.current.delete(session)) return false;
    if (this.offers.get(session.sessionId) === session) this.offers.delete(session.sessionId);
    const nodeId = session.remote?.nodeId;
    if (nodeId !== undefined && this.byNode.get(nodeId) === session) this.byNode.delete(nodeId);
    return true;
  }

  all(): Session[] {
    return [...this.current];
  }
}
