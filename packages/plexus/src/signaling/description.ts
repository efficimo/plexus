import { fromBase64Url, toBase64Url } from "../identity/encoding.js";
import { ByteReader, ByteWriter, fromUtf8, MalformedSignal, utf8 } from "./bytes.js";

/**
 * Description WebRTC réduite à ce qui change d'une connexion à l'autre : empreinte DTLS,
 * identifiants ICE, rôle DTLS, adresses. Plexus ouvre toujours un seul DataChannel de la même
 * façon : le reste du SDP est constant, et reconstruit à l'arrivée. Un SDP qui sort de ce cadre
 * (autre transport, options inhabituelles) voyage en texte.
 */

/** Adresses gardées au plus, quelle que soit la place disponible. */
const MAX_CANDIDATES = 8;

const RAW = 0;
const PACKED = 1;
const SETUPS = ["actpass", "active", "passive"] as const;
const TYPES = ["host", "srflx", "relay"] as const;
/** Priorité ICE recommandée par type (RFC 8445, § 5.1.2.2). */
const TYPE_PREFERENCE = { host: 126, srflx: 100, relay: 0 } as const;
/** Taille de message supposée quand le SDP n'en dit rien (RFC 8841) : 2^16. */
const DEFAULT_MESSAGE_SIZE_LOG2 = 16;

interface Candidate {
  type: (typeof TYPES)[number];
  address: string;
  port: number;
  priority: number;
}

interface Description {
  setup: (typeof SETUPS)[number];
  messageSizeLog2: number;
  fingerprint: Uint8Array;
  ufrag: string;
  pwd: string;
  candidates: Candidate[];
}

/**
 * `maxBytes` : les adresses sont ajoutées, de la plus utile à la moins utile, tant qu'elles y
 * tiennent. La première passe toujours : sans elle, l'offre ne servirait à rien.
 */
export function packDescription(
  sdp: string,
  { maxBytes = Number.POSITIVE_INFINITY }: { maxBytes?: number } = {},
): Uint8Array<ArrayBuffer> {
  const description = parse(sdp);
  if (!description) return new ByteWriter().uint(RAW, 1).raw(utf8(sdp)).done();
  const { setup, messageSizeLog2, fingerprint, ufrag, pwd } = description;
  const fixed = new ByteWriter()
    .uint(messageSizeLog2, 1)
    .raw(fingerprint)
    .raw(packText(ufrag))
    .raw(packText(pwd))
    .done();
  const candidates: Uint8Array[] = [];
  let size = 1 + fixed.length;
  for (const candidate of byUsefulness(description.candidates)) {
    if (candidates.length === MAX_CANDIDATES) break;
    const packed = packCandidate(candidate);
    if (candidates.length > 0 && size + packed.length > maxBytes) continue;
    candidates.push(packed);
    size += packed.length;
  }
  const writer = new ByteWriter()
    .uint((PACKED << 6) | (SETUPS.indexOf(setup) << 4) | candidates.length, 1)
    .raw(fixed);
  for (const candidate of candidates) writer.raw(candidate);
  return writer.done();
}

export function unpackDescription(bytes: Uint8Array): string {
  const reader = new ByteReader(bytes);
  const head = reader.uint(1);
  if (head === RAW) return fromUtf8(reader.rest());
  const setup = SETUPS[(head >> 4) & 3];
  if (head >> 6 !== PACKED || !setup) throw new MalformedSignal("unknown description");
  const messageSizeLog2 = reader.uint(1);
  if (messageSizeLog2 > 40) throw new MalformedSignal("message size");
  const fingerprint = reader.raw(32);
  const ufrag = unpackText(reader);
  const pwd = unpackText(reader);
  const candidates = Array.from({ length: head & 15 }, () => unpackCandidate(reader));
  reader.end();
  const session = [
    "v=0",
    "o=- 1 1 IN IP4 127.0.0.1",
    "s=-",
    "t=0 0",
    "a=group:BUNDLE 0",
    "m=application 9 UDP/DTLS/SCTP webrtc-datachannel",
    "c=IN IP4 0.0.0.0",
    ...candidates.map(candidateLine),
    `a=ice-ufrag:${ufrag}`,
    `a=ice-pwd:${pwd}`,
    "a=ice-options:trickle",
    `a=fingerprint:sha-256 ${Array.from(fingerprint, hexPair).join(":")}`,
    `a=setup:${setup}`,
    "a=mid:0",
    "a=sctp-port:5000",
    `a=max-message-size:${2 ** messageSizeLog2}`,
  ];
  return `${session.join("\r\n")}\r\n`;
}

const hexPair = (byte: number): string => byte.toString(16).padStart(2, "0").toUpperCase();

/** `undefined` : ce SDP ne se réduit pas sans perte, il voyagera en texte. */
function parse(sdp: string): Description | undefined {
  const value = (name: string) => new RegExp(`^a=${name}:(.*?)\\r?$`, "m").exec(sdp)?.[1];
  const setup = SETUPS.find((known) => known === value("setup"));
  const hash = /^sha-256 ((?:[0-9a-f]{2}:){31}[0-9a-f]{2})$/i.exec(value("fingerprint") ?? "")?.[1];
  const [ufrag, pwd] = [value("ice-ufrag"), value("ice-pwd")];
  if (!setup || !hash || !ufrag || !pwd || !isPackable(ufrag) || !isPackable(pwd)) return undefined;
  const media = sdp.match(/^m=.*$/gm) ?? [];
  if (media.length !== 1 || !/webrtc-datachannel\r?$/.test(media[0] ?? "")) return undefined;
  if (value("mid") !== "0" || value("sctp-port") !== "5000") return undefined;
  const messageSize = Number(value("max-message-size") ?? 2 ** DEFAULT_MESSAGE_SIZE_LOG2);
  // 0 : sans limite.
  const messageSizeLog2 = messageSize === 0 ? 30 : Math.floor(Math.log2(messageSize));
  if (!(messageSizeLog2 >= 0 && messageSizeLog2 <= 40)) return undefined;
  const candidates = [...sdp.matchAll(/^a=candidate:(.*?)\r?$/gm)]
    .map(([, line]) => parseCandidate(line as string))
    .filter((candidate) => candidate !== undefined);
  return {
    setup,
    messageSizeLog2,
    fingerprint: Uint8Array.from(hash.split(":"), (pair) => Number.parseInt(pair, 16)),
    ufrag,
    pwd,
    candidates,
  };
}

/** Seulement l'UDP : les candidats TCP d'un navigateur ne reçoivent aucune connexion. */
function parseCandidate(line: string): Candidate | undefined {
  const [, component, protocol, priority, address, port, , type] = line.split(" ");
  const known = TYPES.find((name) => name === type);
  if (component !== "1" || protocol?.toLowerCase() !== "udp" || !known || !address) {
    return undefined;
  }
  return { type: known, address, port: Number(port), priority: Number(priority) };
}

/** Une adresse de chaque type d'abord (locale, publique, relais), puis les autres. */
function byUsefulness(candidates: Candidate[]): Candidate[] {
  const sorted = [...candidates].sort((a, b) => b.priority - a.priority);
  const first = TYPES.map((type) => sorted.find((candidate) => candidate.type === type)).filter(
    (candidate) => candidate !== undefined,
  );
  return [...first, ...sorted.filter((candidate) => !first.includes(candidate))];
}

function candidateLine({ type, address, port }: Omit<Candidate, "priority">, index: number) {
  // Décroissante dans l'ordre reçu : le premier de son type reste le préféré.
  const priority = TYPE_PREFERENCE[type] * 2 ** 24 + (65_535 - index) * 2 ** 8 + 255;
  // Obligatoires pour une adresse vue de l'extérieur ; l'adresse locale n'a pas à être révélée.
  const related = type === "host" ? "" : " raddr 0.0.0.0 rport 0";
  return `a=candidate:${index + 1} 1 udp ${priority} ${address} ${port} typ ${type}${related}`;
}

// --- Adresses : un octet (type, forme), l'adresse, le port ---

const IPV4 = 0;
const IPV6 = 1;
const MDNS = 2;
const NAME = 3;
const UUID_LOCAL =
  /^([0-9a-f]{8})-([0-9a-f]{4})-([0-9a-f]{4})-([0-9a-f]{4})-([0-9a-f]{12})\.local$/;

function packCandidate({ type, address, port }: Candidate): Uint8Array {
  const [form, bytes] = packAddress(address);
  const writer = new ByteWriter().uint((TYPES.indexOf(type) << 2) | form, 1);
  if (form === NAME) writer.sized(bytes, 1);
  else writer.raw(bytes);
  return writer.uint(port, 2).done();
}

function unpackCandidate(reader: ByteReader): Omit<Candidate, "priority"> {
  const head = reader.uint(1);
  const type = TYPES[head >> 2];
  if (!type) throw new MalformedSignal("candidate type");
  const address = unpackAddress(head & 3, reader);
  return { type, address, port: reader.uint(2) };
}

function packAddress(address: string): [form: number, bytes: Uint8Array] {
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(address);
  if (ipv4) return [IPV4, Uint8Array.from(ipv4.slice(1), Number)];
  const uuid = UUID_LOCAL.exec(address);
  if (uuid) return [MDNS, fromHex(uuid.slice(1).join(""))];
  const ipv6 = parseIpv6(address);
  if (ipv6) return [IPV6, ipv6];
  return [NAME, utf8(address)];
}

function unpackAddress(form: number, reader: ByteReader): string {
  if (form === IPV4) return reader.raw(4).join(".");
  if (form === MDNS) {
    const hex = Array.from(reader.raw(16), (byte) => byte.toString(16).padStart(2, "0")).join("");
    const groups = [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20)];
    return `${[...groups, hex.slice(20)].join("-")}.local`;
  }
  if (form === IPV6) {
    const groups = Array.from({ length: 8 }, () => reader.uint(2).toString(16));
    return groups.join(":");
  }
  const name = fromUtf8(reader.sized(1));
  // Le nom est recopié dans une ligne de SDP : rien qui puisse en ouvrir une autre.
  if (!/^[\w.:%-]+$/.test(name)) throw new MalformedSignal("candidate address");
  return name;
}

function parseIpv6(address: string): Uint8Array | undefined {
  if (!/^[0-9a-f:]+$/i.test(address) || !address.includes(":")) return undefined;
  const [head = "", tail, extra] = address.split("::");
  if (extra !== undefined) return undefined;
  const groups = (part: string) => (part === "" ? [] : part.split(":"));
  const [left, right] = [groups(head), groups(tail ?? "")];
  const missing = 8 - left.length - right.length;
  if (tail === undefined ? missing !== 0 : missing < 1) return undefined;
  const all = [...left, ...Array<string>(missing).fill("0"), ...right];
  if (all.some((group) => !/^[0-9a-f]{1,4}$/i.test(group))) return undefined;
  const writer = new ByteWriter();
  for (const group of all) writer.uint(Number.parseInt(group, 16), 2);
  return writer.done();
}

// --- Identifiants ICE : un octet (alphabet, longueur), puis les caractères regroupés ---

const HEX = 0;
const BASE64 = 1;

/** Caractères permis par ICE ; au-delà de 63, l'octet d'en-tête ne suffit plus. */
const isPackable = (text: string): boolean => /^[A-Za-z0-9+/]{4,63}$/.test(text);

/** Firefox tire ses identifiants en hexadécimal, les autres navigateurs en base64. */
function packText(text: string): Uint8Array {
  const hex = text.length % 2 === 0 && /^[0-9a-f]+$/.test(text);
  const bytes = hex
    ? fromHex(text)
    : // Le remplissage par « A » (six bits nuls) se retire à la lecture, d'après la longueur.
      fromBase64Url(text.padEnd(Math.ceil(text.length / 4) * 4, "A")).slice(
        0,
        Math.ceil((text.length * 6) / 8),
      );
  return new ByteWriter()
    .uint(((hex ? HEX : BASE64) << 6) | text.length, 1)
    .raw(bytes)
    .done();
}

function unpackText(reader: ByteReader): string {
  const head = reader.uint(1);
  const length = head & 63;
  if (head >> 6 === HEX) {
    const bytes = reader.raw(Math.ceil(length / 2));
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  }
  if (head >> 6 !== BASE64) throw new MalformedSignal("ICE credentials");
  return toBase64Url(reader.raw(Math.ceil((length * 6) / 8)))
    .slice(0, length)
    .replace(/-/g, "+")
    .replace(/_/g, "/");
}

const fromHex = (hex: string): Uint8Array =>
  Uint8Array.from(hex.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16));
