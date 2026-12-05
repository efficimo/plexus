import type * as z from "zod/mini";
import { PlexusIdentityError } from "../errors.js";
import type { PublicKeyJwkSchema } from "../wire.js";
import { fromBase64Url, toBase64Url, toHex } from "./encoding.js";

const EC = { namedCurve: "P-256" } as const;
const ECDSA_SIGN = { name: "ECDSA", hash: "SHA-256" } as const;

/** Clé publique P-256 d'un nœud, au format JWK minimal. */
export type PublicKeyJwk = z.infer<typeof PublicKeyJwkSchema>;

/** Clés telles que les range un stockage capable de conserver des `CryptoKey` (IndexedDB). */
export interface IdentityKeys {
  publicKey: PublicKeyJwk;
  /** ECDSA, non extractible. */
  signingKey: CryptoKey;
  /** ECDH, non extractible. */
  agreementKey: CryptoKey;
  /** Copie ECDSA extractible, présente seulement pour une identité exportable. */
  exportKey?: CryptoKey;
}

export interface IdentityOptions {
  /**
   * Garde la possibilité d'exporter la clé privée (sauvegarde, changement d'appareil). Doit être
   * décidé à la création : une identité non exportable ne pourra jamais quitter ce navigateur.
   */
  exportable?: boolean;
}

function toPublicJwk(jwk: JsonWebKey): PublicKeyJwk {
  if (jwk.kty !== "EC" || jwk.crv !== "P-256" || !jwk.x || !jwk.y) {
    throw new PlexusIdentityError("Expected a P-256 public key");
  }
  return { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y };
}

/**
 * Identité d'un nœud : une seule paire P-256, utilisée à la fois pour signer (ECDSA) et pour
 * convenir d'un secret partagé (ECDH). Le `nodeId` est l'empreinte de la clé publique : il ne peut
 * pas être usurpé sans la clé privée.
 *
 * Les clés privées sont importées en non extractible : aucun script ne peut les lire, seulement
 * s'en servir. Seule une identité créée `exportable` garde de quoi produire une sauvegarde.
 */
export class PlexusIdentity {
  private constructor(
    readonly nodeId: string,
    readonly publicKey: PublicKeyJwk,
    private readonly signingKey: CryptoKey,
    private readonly agreementKey: CryptoKey,
    private readonly exportKey?: CryptoKey,
  ) {}

  get exportable(): boolean {
    return this.exportKey !== undefined;
  }

  /** Génère une nouvelle identité. */
  static async generate(options: IdentityOptions = {}): Promise<PlexusIdentity> {
    const pair = await crypto.subtle.generateKey({ name: "ECDSA", ...EC }, true, ["sign"]);
    const pkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
    try {
      return await PlexusIdentity.fromPkcs8(pkcs8, options);
    } finally {
      pkcs8.fill(0);
    }
  }

  /** Reconstruit une identité depuis sa clé privée PKCS#8 (sauvegarde déchiffrée). */
  static async fromPkcs8(
    pkcs8: Uint8Array<ArrayBuffer>,
    options: IdentityOptions = {},
  ): Promise<PlexusIdentity> {
    // Import transitoire extractible, uniquement pour lire la partie publique.
    const probe = await crypto.subtle.importKey("pkcs8", pkcs8, { name: "ECDSA", ...EC }, true, [
      "sign",
    ]);
    const publicKey = toPublicJwk(await crypto.subtle.exportKey("jwk", probe));
    const [signingKey, agreementKey] = await Promise.all([
      crypto.subtle.importKey("pkcs8", pkcs8, { name: "ECDSA", ...EC }, false, ["sign"]),
      crypto.subtle.importKey("pkcs8", pkcs8, { name: "ECDH", ...EC }, false, ["deriveBits"]),
    ]);
    const exportKey = options.exportable ? probe : undefined;
    return new PlexusIdentity(
      await PlexusIdentity.nodeIdOf(publicKey),
      publicKey,
      signingKey,
      agreementKey,
      exportKey,
    );
  }

  /** Reconstruit une identité depuis des clés conservées telles quelles (IndexedDB). */
  static async fromKeys(keys: IdentityKeys): Promise<PlexusIdentity> {
    const publicKey = toPublicJwk(keys.publicKey);
    return new PlexusIdentity(
      await PlexusIdentity.nodeIdOf(publicKey),
      publicKey,
      keys.signingKey,
      keys.agreementKey,
      keys.exportKey,
    );
  }

  /** `nodeId` correspondant à une clé publique : SHA-256 du point brut, 16 octets en hexadécimal. */
  static async nodeIdOf(publicKey: JsonWebKey): Promise<string> {
    const key = await crypto.subtle.importKey(
      "jwk",
      toPublicJwk(publicKey),
      { name: "ECDSA", ...EC },
      true,
      ["verify"],
    );
    const raw = await crypto.subtle.exportKey("raw", key);
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", raw));
    return toHex(digest.subarray(0, 16));
  }

  /** Vérifie une signature produite par `sign()`. Retourne `false` sur toute entrée invalide. */
  static async verify(
    publicKey: JsonWebKey,
    data: Uint8Array<ArrayBuffer>,
    signature: string,
  ): Promise<boolean> {
    try {
      const key = await crypto.subtle.importKey(
        "jwk",
        toPublicJwk(publicKey),
        { name: "ECDSA", ...EC },
        false,
        ["verify"],
      );
      return await crypto.subtle.verify(ECDSA_SIGN, key, fromBase64Url(signature), data);
    } catch {
      return false;
    }
  }

  /** Signe des octets ; la signature est encodée en base64url. */
  async sign(data: Uint8Array<ArrayBuffer>): Promise<string> {
    return toBase64Url(await crypto.subtle.sign(ECDSA_SIGN, this.signingKey, data));
  }

  /** Secret partagé ECDH (32 octets) avec un autre nœud, identique des deux côtés. */
  async deriveSharedSecret(peerPublicKey: JsonWebKey): Promise<ArrayBuffer> {
    const peer = await crypto.subtle.importKey(
      "jwk",
      toPublicJwk(peerPublicKey),
      { name: "ECDH", ...EC },
      false,
      [],
    );
    return crypto.subtle.deriveBits({ name: "ECDH", public: peer }, this.agreementKey, 256);
  }

  /** Clés à confier à un stockage capable de conserver des `CryptoKey`. */
  toKeys(): IdentityKeys {
    return {
      publicKey: this.publicKey,
      signingKey: this.signingKey,
      agreementKey: this.agreementKey,
      ...(this.exportKey && { exportKey: this.exportKey }),
    };
  }

  /** Clé privée PKCS#8. Lève `PlexusIdentityError` si l'identité n'est pas exportable. */
  async exportPkcs8(): Promise<Uint8Array<ArrayBuffer>> {
    if (!this.exportKey) {
      throw new PlexusIdentityError("This identity was created non-exportable");
    }
    return new Uint8Array(await crypto.subtle.exportKey("pkcs8", this.exportKey));
  }
}
