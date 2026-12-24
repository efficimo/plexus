import type { SubscriptionInterface } from "@efficimo/observable";
import { canonicalBytes, toBase64Url } from "../identity/encoding.js";
import { PlexusIdentity } from "../identity/PlexusIdentity.js";
import type { PlexusUser, UserVerifier } from "../identity/user.js";
import type { PeerLink } from "../transport/PeerTransport.js";
import { LinkFrameSchema } from "../wire.js";
import type { Remote } from "./sessions.js";

/**
 * Présentations sur un lien ouvert par une invitation minimale, qui ne disait pas qui invite.
 * Chacun signe l'offre et la réponse telles qu'il les a vues. Elles portent les empreintes DTLS du
 * canal : un intermédiaire qui aurait mis la sienne ne peut pas faire suivre l'identité d'un autre.
 *
 * Le lien reste en quarantaine jusque-là : rien n'y est routé ni remis à l'application.
 */

/** Une identité pèse 2 ou 3 ko : au-delà, le pair n'est pas en train de se présenter. */
const MAX_FRAME_LENGTH = 16_384;

export type LinkRole = "offer" | "answer";

/** L'offre et la réponse qui ont ouvert le lien, octet pour octet. */
export interface Transcript {
  offer: Uint8Array;
  answer: Uint8Array;
}

/** Les trames d'un lien en quarantaine, une à une. */
export class LinkFrames {
  private readonly received: string[] = [];
  private waiting?: { resolve(data: string): void; reject(error: Error): void };
  private closed = false;
  private readonly subscriptions: SubscriptionInterface[];

  /** À créer dès que le lien est obtenu : une trame arrivée avant serait perdue. */
  constructor(private readonly link: PeerLink) {
    this.subscriptions = [
      link.onMessage.subscribe((data) => {
        if (this.waiting) this.waiting.resolve(data);
        else this.received.push(data);
        this.waiting = undefined;
      }),
      link.onClose.subscribe(() => {
        this.closed = true;
        this.waiting?.reject(gone());
        this.waiting = undefined;
      }),
    ];
  }

  send(data: string): void {
    if (this.closed) throw gone();
    this.link.send(data);
  }

  async next(): Promise<unknown> {
    const data =
      this.received.shift() ??
      (await new Promise<string>((resolve, reject) => {
        if (this.closed) reject(gone());
        else this.waiting = { resolve, reject };
      }));
    if (data.length > MAX_FRAME_LENGTH) throw new Error("Unexpected frame before identification");
    try {
      return JSON.parse(data);
    } catch {
      throw new Error("Unexpected frame before identification");
    }
  }

  stop(): void {
    for (const subscription of this.subscriptions) subscription.unsubscribe();
  }
}

const gone = () => new Error("Peer refused the link, or left before it opened");

interface Presentation {
  from: string;
  fromInstanceId: string;
  fromUser: PlexusUser;
}

function presentationBytes(who: Presentation, role: LinkRole, transcript: Transcript) {
  return canonicalBytes([
    "plexus-link-identity",
    // Une présentation renvoyée à son auteur ne vaut pas pour l'autre rôle.
    role,
    toBase64Url(transcript.offer),
    toBase64Url(transcript.answer),
    who.from,
    who.fromInstanceId,
    who.fromUser.certificate.signature,
    who.fromUser.profile.signature,
  ]);
}

/** La trame `identity` de ce nœud. */
export async function present(
  identity: PlexusIdentity,
  instanceId: string,
  user: PlexusUser,
  role: LinkRole,
  transcript: Transcript,
): Promise<string> {
  const who = { from: identity.nodeId, fromInstanceId: instanceId, fromUser: user };
  return JSON.stringify({
    link: "identity",
    ...who,
    publicKey: identity.publicKey,
    signature: await identity.sign(presentationBytes(who, role, transcript)),
  });
}

/** Vérifie la trame `identity` du pair, dont `role` est le rôle. */
export async function recognize(
  frame: unknown,
  role: LinkRole,
  transcript: Transcript,
  users: UserVerifier,
): Promise<Remote & { instanceId: string }> {
  const parsed = LinkFrameSchema.safeParse(frame);
  if (!parsed.success || parsed.data.link !== "identity") {
    throw new Error("Unexpected frame before identification");
  }
  const { from, fromInstanceId, fromUser, publicKey, signature } = parsed.data;
  if (
    (await PlexusIdentity.nodeIdOf(publicKey).catch(() => null)) !== from ||
    !(await PlexusIdentity.verify(
      publicKey,
      presentationBytes(parsed.data, role, transcript),
      signature,
    )) ||
    !(await users.verify(fromUser, from))
  ) {
    throw new Error(`Rejected unauthenticated link claiming to come from ${from}`);
  }
  return { nodeId: from, instanceId: fromInstanceId, publicKey, user: fromUser };
}

/** « Je t'accepte » : la dernière trame avant l'ouverture. */
export const READY = JSON.stringify({ link: "ready" });

export function assertReady(frame: unknown): void {
  const parsed = LinkFrameSchema.safeParse(frame);
  if (!parsed.success || parsed.data.link !== "ready") {
    throw new Error("Unexpected frame before identification");
  }
}
