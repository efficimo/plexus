import { PlexusIdentityError } from "../errors.js";
import { fromBase64Url, toBase64Url } from "../identity/encoding.js";
import { PlexusIdentity, type PublicKeyJwk } from "../identity/PlexusIdentity.js";
import { COMPRESSED_KEY_BYTES, compressKey, decompressKey } from "../identity/point.js";
import {
  type PlexusUser,
  summarize,
  type UserProfile,
  type UserSummary,
  UserVerifier,
} from "../identity/user.js";
import { MAX_METADATA_BYTES, UserMetadataSchema } from "../wire.js";
import { ByteReader, ByteWriter, concatBytes, fromUtf8, MalformedSignal, utf8 } from "./bytes.js";
import { packDescription, unpackDescription } from "./description.js";

/**
 * Les invitations : l'offre et la réponse que l'application transporte elle-même (lien, QR code,
 * tag NFC…). Deux formats binaires, conçus dans `docs/link-join.md` (« Les formats ») :
 *
 * - `signed` : l'identité de l'émetteur et sa signature voyagent avec l'invitation ;
 * - `minimal` : le strict nécessaire pour ouvrir le lien ; l'identité est vérifiée ensuite, sur le
 *   lien lui-même (`identify.ts`), avant tout autre échange.
 */
export type SignalFormat = "signed" | "minimal";

/** Longueur maximale d'une offre minimale : elle tient, enrobée, dans un tag NFC de 128 octets. */
export const MAX_MINIMAL_BYTES = 100;
/** Longueur maximale du nom d'une offre minimale, en octets UTF-8. */
export const MAX_LABEL_BYTES = 20;
/** Début de l'empreinte de l'offre, qui désigne dans une réponse minimale celle à qui elle répond. */
const TAG_BYTES = 4;

/** Premier octet d'un signal : version du format (4 bits), puis sa nature. */
const VERSION = 1;
const SIGNED_OFFER = 0;
const SIGNED_ANSWER = 1;
const MINIMAL_OFFER = 2;
const MINIMAL_ANSWER = 3;

const UUID_BYTES = 16;
const TIME_BYTES = 6;
const SIGNATURE_BYTES = 64;
/** Le nœud et l'utilisateur ont la même clé : elle n'est écrite qu'une fois. */
const SAME_KEY = 1;

export interface SignedSignal {
  format: "signed";
  kind: "offer" | "answer";
  sessionId: string;
  from: string;
  fromInstanceId: string;
  publicKey: PublicKeyJwk;
  fromUser: PlexusUser;
  expiresAt: number;
  sdp: string;
  /** Ce que couvre `signature`, destinataire non compris. */
  content: Uint8Array<ArrayBuffer>;
  signature: string;
}

export interface MinimalOffer {
  format: "minimal";
  kind: "offer";
  /** Nom choisi par l'émetteur, non vérifié : à montrer comme une indication, pas une preuve. */
  label?: string;
  sdp: string;
}

export interface MinimalAnswer {
  format: "minimal";
  kind: "answer";
  tag: string;
  sdp: string;
}

export type Invitation = SignedSignal | MinimalOffer | MinimalAnswer;

// --- Format signé ---

/**
 * Le destinataire d'une réponse (`to`, l'auteur de l'offre) est signé sans être écrit : lui seul
 * retrouve les octets signés. Une réponse détournée vers un autre nœud y est invalide.
 */
const signedBytes = (content: Uint8Array, to: string) =>
  concatBytes(utf8(`plexus-invitation|${to}|`), content);

export async function encodeSigned(
  fields: {
    kind: "offer" | "answer";
    sessionId: string;
    instanceId: string;
    user: PlexusUser;
    expiresAt: number;
    sdp: string;
    /** Auteur de l'offre à laquelle on répond. */
    to?: string;
  },
  identity: PlexusIdentity,
): Promise<Uint8Array<ArrayBuffer>> {
  const { certificate, profile } = fields.user;
  const nodeKey = compressKey(identity.publicKey);
  const userKey = compressKey(certificate.userPublicKey);
  const sameKey = certificate.userId === identity.nodeId;
  const writer = new ByteWriter()
    .uint((VERSION << 4) | (fields.kind === "offer" ? SIGNED_OFFER : SIGNED_ANSWER), 1)
    .raw(packUuid(fields.sessionId))
    .raw(packUuid(fields.instanceId))
    .uint(fields.expiresAt, TIME_BYTES)
    .uint(sameKey ? SAME_KEY : 0, 1)
    .raw(nodeKey);
  if (!sameKey) writer.raw(userKey);
  const content = writer
    .uint(certificate.issuedAt, TIME_BYTES)
    .raw(packSignature(certificate.signature))
    .uint(profile.issuedAt, TIME_BYTES)
    .raw(packSignature(profile.signature))
    .sized(utf8(JSON.stringify(profile.metadata)), 2)
    .sized(packDescription(fields.sdp), 2)
    .done();
  const signature = await identity.sign(signedBytes(content, fields.to ?? ""));
  return concatBytes(content, fromBase64Url(signature));
}

async function decodeSigned(bytes: Uint8Array, kind: "offer" | "answer"): Promise<SignedSignal> {
  const reader = new ByteReader(bytes);
  reader.uint(1);
  const sessionId = unpackUuid(reader);
  const fromInstanceId = unpackUuid(reader);
  const expiresAt = reader.uint(TIME_BYTES);
  const sameKey = reader.uint(1) === SAME_KEY;
  const publicKey = unpackKey(reader);
  const userPublicKey = sameKey ? publicKey : unpackKey(reader);
  const [from, userId] = await Promise.all([
    PlexusIdentity.nodeIdOf(publicKey),
    PlexusIdentity.nodeIdOf(userPublicKey),
  ]);
  const certificate = {
    userId,
    userPublicKey,
    nodeId: from,
    issuedAt: reader.uint(TIME_BYTES),
    signature: unpackSignature(reader),
  };
  const profile: UserProfile = {
    userId,
    userPublicKey,
    issuedAt: reader.uint(TIME_BYTES),
    signature: unpackSignature(reader),
    metadata: unpackMetadata(reader.sized(2)),
  };
  const sdp = unpackDescription(reader.sized(2));
  const content = bytes.slice(0, reader.position);
  const signature = unpackSignature(reader);
  reader.end();
  return {
    format: "signed",
    kind,
    sessionId,
    from,
    fromInstanceId,
    publicKey,
    fromUser: { certificate, profile },
    expiresAt,
    sdp,
    content,
    signature,
  };
}

/**
 * Vérifie la signature du nœud, puis son utilisateur. `to` : ce nœud, pour une réponse. Lève une
 * erreur si l'un des deux est faux.
 */
export async function verifySigned(
  signal: SignedSignal,
  to: string,
  users: UserVerifier,
): Promise<void> {
  const signed = signedBytes(signal.content, signal.kind === "answer" ? to : "");
  if (
    !(await PlexusIdentity.verify(signal.publicKey, signed, signal.signature)) ||
    !(await users.verify(signal.fromUser, signal.from))
  ) {
    throw new Error(`Rejected unauthenticated signal claiming to come from ${signal.from}`);
  }
}

// --- Format minimal ---

export function encodeMinimalOffer(sdp: string, label = ""): Uint8Array<ArrayBuffer> {
  const name = utf8(label);
  if (name.length > MAX_LABEL_BYTES) {
    throw new RangeError(`label must be at most ${MAX_LABEL_BYTES} bytes long in UTF-8`);
  }
  if (!isPrintable(label)) throw new TypeError("label must not contain control characters");
  const head = new ByteWriter()
    .uint((VERSION << 4) | MINIMAL_OFFER, 1)
    .sized(name, 1)
    .done();
  return concatBytes(head, packDescription(sdp, { maxBytes: MAX_MINIMAL_BYTES - head.length }));
}

export async function encodeMinimalAnswer(
  offer: Uint8Array,
  sdp: string,
): Promise<Uint8Array<ArrayBuffer>> {
  const head = new ByteWriter()
    .uint((VERSION << 4) | MINIMAL_ANSWER, 1)
    .raw(fromBase64Url(await offerTag(offer)))
    .done();
  return concatBytes(head, packDescription(sdp, { maxBytes: MAX_MINIMAL_BYTES - head.length }));
}

/** Désigne une offre minimale dans sa réponse, sans qu'elle ait à porter d'identifiant. */
export async function offerTag(offer: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", offer.slice());
  return toBase64Url(new Uint8Array(digest, 0, TAG_BYTES));
}

function decodeMinimalOffer(bytes: Uint8Array): MinimalOffer {
  const reader = new ByteReader(bytes);
  reader.uint(1);
  const name = reader.sized(1);
  const label = fromUtf8(name);
  if (name.length > MAX_LABEL_BYTES || !isPrintable(label)) throw new MalformedSignal("label");
  const sdp = unpackDescription(reader.rest());
  return { format: "minimal", kind: "offer", ...(label && { label }), sdp };
}

function decodeMinimalAnswer(bytes: Uint8Array): MinimalAnswer {
  const reader = new ByteReader(bytes);
  reader.uint(1);
  const tag = toBase64Url(reader.raw(TAG_BYTES));
  return { format: "minimal", kind: "answer", tag, sdp: unpackDescription(reader.rest()) };
}

/** Ni caractère de contrôle, ni inversion du sens d'écriture : le nom est montré tel quel. */
const isPrintable = (text: string): boolean => !/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(text);

// --- Lecture ---

/** Lit un signal sans rien vérifier d'autre que sa forme. */
export async function decodeInvitation(bytes: Uint8Array): Promise<Invitation> {
  if (!(bytes instanceof Uint8Array)) throw new MalformedSignal("expected a Uint8Array");
  const head = bytes[0];
  if (head === undefined) throw new MalformedSignal("empty");
  if (head >> 4 !== VERSION) throw new MalformedSignal("unknown version");
  switch (head & 15) {
    case SIGNED_OFFER:
      return decodeSigned(bytes, "offer");
    case SIGNED_ANSWER:
      return decodeSigned(bytes, "answer");
    case MINIMAL_OFFER:
      return decodeMinimalOffer(bytes);
    case MINIMAL_ANSWER:
      return decodeMinimalAnswer(bytes);
    default:
      throw new MalformedSignal("unknown kind");
  }
}

/** Ce qu'on peut dire d'un signal avant de l'accepter (`inspectSignal`). */
export type SignalInfo =
  | {
      kind: "offer";
      format: "signed";
      /** Qui invite : identité vérifiée. */
      from: UserSummary & { nodeId: string };
      expiresAt: number;
    }
  | {
      kind: "offer";
      format: "minimal";
      /** Nom annoncé, que rien ne prouve avant l'ouverture du lien. */
      label?: string;
    }
  | { kind: "answer"; format: SignalFormat };

/**
 * Lit un signal sans nœud ni connexion, pour demander à l'utilisateur s'il veut l'accepter. Une
 * offre signée est vérifiée : lève une erreur si elle est mal formée, falsifiée ou expirée.
 */
export async function inspectSignal(bytes: Uint8Array): Promise<SignalInfo> {
  const signal = await decodeInvitation(bytes);
  if (signal.kind === "answer") return { kind: "answer", format: signal.format };
  if (signal.format === "minimal") {
    return {
      kind: "offer",
      format: "minimal",
      ...(signal.label !== undefined && { label: signal.label }),
    };
  }
  await verifySigned(signal, "", new UserVerifier());
  assertFresh(signal);
  return {
    kind: "offer",
    format: "signed",
    from: { nodeId: signal.from, ...summarize(signal.fromUser) },
    expiresAt: signal.expiresAt,
  };
}

export function assertFresh(signal: SignedSignal): void {
  if (signal.expiresAt < Date.now()) throw new Error(`Expired signal from ${signal.from}`);
}

// --- Champs ---

function packUuid(uuid: string): Uint8Array {
  const hex = uuid.replaceAll("-", "");
  if (!/^[0-9a-f]{32}$/.test(hex)) throw new TypeError(`Not a UUID: ${uuid}`);
  return Uint8Array.from(hex.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16));
}

function unpackUuid(reader: ByteReader): string {
  const hex = Array.from(reader.raw(UUID_BYTES), (b) => b.toString(16).padStart(2, "0")).join("");
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
}

function unpackKey(reader: ByteReader): PublicKeyJwk {
  try {
    return decompressKey(reader.raw(COMPRESSED_KEY_BYTES));
  } catch (error) {
    if (error instanceof MalformedSignal) throw error;
    throw new MalformedSignal("public key");
  }
}

function packSignature(signature: string): Uint8Array {
  const bytes = fromBase64Url(signature);
  if (bytes.length !== SIGNATURE_BYTES) throw new PlexusIdentityError("Unexpected signature size");
  return bytes;
}

const unpackSignature = (reader: ByteReader): string => toBase64Url(reader.raw(SIGNATURE_BYTES));

function unpackMetadata(bytes: Uint8Array): UserProfile["metadata"] {
  if (bytes.length > MAX_METADATA_BYTES) throw new MalformedSignal("profile too large");
  let metadata: unknown;
  try {
    metadata = JSON.parse(fromUtf8(bytes));
  } catch {
    throw new MalformedSignal("profile");
  }
  const parsed = UserMetadataSchema.safeParse(metadata);
  if (!parsed.success) throw new MalformedSignal("profile");
  return parsed.data;
}
