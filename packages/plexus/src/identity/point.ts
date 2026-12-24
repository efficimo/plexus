import { fromBase64Url, toBase64Url } from "./encoding.js";
import type { PublicKeyJwk } from "./PlexusIdentity.js";

/**
 * Clé publique P-256 sur 33 octets (point compressé, SEC 1) : la parité de `y`, puis `x`.
 * WebCrypto ne sait pas importer ce format partout ; `y` est donc recalculé ici. Rien de secret :
 * le calcul n'a pas à être en temps constant.
 */
export const COMPRESSED_KEY_BYTES = 33;

const P = 2n ** 256n - 2n ** 224n + 2n ** 192n + 2n ** 96n - 1n;
const B = 0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604bn;

export function compressKey(key: PublicKeyJwk): Uint8Array<ArrayBuffer> {
  const x = fromBase64Url(key.x);
  const y = fromBase64Url(key.y);
  if (x.length !== 32 || y.length !== 32) throw new TypeError("Not a P-256 public key");
  const bytes = new Uint8Array(COMPRESSED_KEY_BYTES);
  bytes[0] = 2 + ((y[31] as number) & 1);
  bytes.set(x, 1);
  return bytes;
}

/** Lève une erreur si les octets ne désignent pas un point de la courbe. */
export function decompressKey(bytes: Uint8Array): PublicKeyJwk {
  const parity = (bytes[0] ?? 0) - 2;
  if (bytes.length !== COMPRESSED_KEY_BYTES || (parity !== 0 && parity !== 1)) {
    throw new TypeError("Not a compressed P-256 public key");
  }
  const x = toBigInt(bytes.subarray(1));
  const square = mod(x * x * x - 3n * x + B);
  // P ≡ 3 (mod 4) : la racine, si elle existe, est square^((P + 1) / 4).
  const root = power(square, (P + 1n) / 4n);
  if (x >= P || mod(root * root) !== square) throw new TypeError("Not a point of P-256");
  const y = root % 2n === BigInt(parity) ? root : P - root;
  return { kty: "EC", crv: "P-256", x: toBase64Url(bytes.subarray(1)), y: toBase64Url(to32(y)) };
}

const mod = (value: bigint): bigint => ((value % P) + P) % P;

function power(base: bigint, exponent: bigint): bigint {
  let result = 1n;
  let factor = base;
  for (let rest = exponent; rest > 0n; rest >>= 1n) {
    if (rest & 1n) result = (result * factor) % P;
    factor = (factor * factor) % P;
  }
  return result;
}

const toBigInt = (bytes: Uint8Array): bigint =>
  bytes.reduce((value, byte) => (value << 8n) | BigInt(byte), 0n);

function to32(value: bigint): Uint8Array {
  const bytes = new Uint8Array(32);
  for (let i = 31, rest = value; i >= 0; i--, rest >>= 8n) bytes[i] = Number(rest & 255n);
  return bytes;
}
