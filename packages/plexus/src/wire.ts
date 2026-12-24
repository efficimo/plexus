/**
 * Schémas des formats qui traversent le réseau ou le lobby (Zod Mini). Tout ce qui arrive d'un
 * pair ou du lobby est validé ici avant d'être lu ; les types publics en sont dérivés. Les
 * schémas ne vérifient que la forme : les signatures et empreintes restent vérifiées à part.
 * Les objets sont épurés des champs inconnus, et chaînes et listes sont bornées.
 */
import * as z from "zod/mini";

/** Nombre maximal de nœuds dans la liste `avoid` d'un message. */
export const MAX_AVOID = 32;
/** Taille maximale des métadonnées d'un profil, sérialisées en JSON. */
export const MAX_METADATA_BYTES = 2_048;
/** Nombre maximal de routes par trame `routes` ou de nœuds par trame `withdraw`. */
export const MAX_ROUTES_PER_FRAME = 1_024;
/** Nombre maximal de types annoncés avec leur propre limite (`RouteAdvert.limits.types`). */
export const MAX_ANNOUNCED_TYPES = 32;
/** Plus longue pause qu'une trame `slowDown` peut demander. */
export const MAX_SLOW_DOWN_MS = 60_000;

const text = (max: number) => z.string().check(z.maxLength(max));
const id = () => z.string().check(z.minLength(1), z.maxLength(128));
const signature = () => text(256);
const timestamp = () => z.number();
const count = () => z.int().check(z.minimum(0));
/** Un débit annoncé : strictement positif, borné. */
const rate = () => z.number().check(z.gt(0), z.lte(1_000_000_000));

/** Débit d'un seau à jetons annoncé à un pair (`RateLimits`). */
export const AnnouncedRateSchema = z.object({ messages: rate(), burst: z.optional(rate()) });

/** Limites qu'un nœud annonce à tout le maillage, dans son annonce de route signée. */
export const AnnouncedLimitsSchema = z.object({
  perOrigin: z.object({ messages: rate(), burst: z.optional(rate()), broadcasts: rate() }),
  /** Limites propres à certains types de messages adressés, à la place de `perOrigin`. */
  types: z.optional(
    z.record(text(256), AnnouncedRateSchema).check(
      z.refine((types) => Object.keys(types).length <= MAX_ANNOUNCED_TYPES, {
        message: `At most ${MAX_ANNOUNCED_TYPES} announced types`,
      }),
    ),
  ),
});

export type AnnouncedLimits = z.infer<typeof AnnouncedLimitsSchema>;

function metadataSize(metadata: Record<string, unknown>): number {
  return new TextEncoder().encode(JSON.stringify(metadata)).byteLength;
}

/** Clé publique ECDSA P-256 au format JWK (coordonnées base64url). */
export const PublicKeyJwkSchema = z.object({
  kty: z.literal("EC"),
  crv: z.literal("P-256"),
  x: text(64),
  y: text(64),
});

/** Métadonnées publiques d'un utilisateur (`name`, avatar, rôle…) : un objet JSON libre, borné. */
export const UserMetadataSchema = z.record(z.string(), z.unknown()).check(
  z.refine((metadata) => metadataSize(metadata) <= MAX_METADATA_BYTES, {
    message: `User metadata exceeds ${MAX_METADATA_BYTES} bytes`,
  }),
);

/**
 * Certificat signé par la clé d'un utilisateur : « ce nœud m'appartient ». Un utilisateur
 * (une clé) peut certifier plusieurs nœuds : onglets, appareils.
 */
export const NodeCertificateSchema = z.object({
  /** Empreinte de `userPublicKey`, calculée comme un `nodeId`. */
  userId: id(),
  userPublicKey: PublicKeyJwkSchema,
  nodeId: id(),
  issuedAt: timestamp(),
  signature: signature(),
});

/** Profil public signé par la clé de l'utilisateur : lisible par tous, infalsifiable. */
export const UserProfileSchema = z.object({
  userId: id(),
  userPublicKey: PublicKeyJwkSchema,
  metadata: UserMetadataSchema,
  /** Le profil le plus récent d'un utilisateur l'emporte. */
  issuedAt: timestamp(),
  signature: signature(),
});

/** Ce qu'un nœud présente pour se réclamer d'un utilisateur. */
export const PlexusUserSchema = z.object({
  certificate: NodeCertificateSchema,
  profile: UserProfileSchema,
});

/**
 * Délégation signée par la clé d'un utilisateur : « ce navigateur m'appartient ». Elle désigne une
 * clé d'appareil, partagée par les onglets du navigateur invité, qui signe ensuite les demandes de
 * certificat de chacun de ses nœuds. Ne circule qu'entre nœuds d'un même utilisateur.
 */
export const DeviceDelegationSchema = z.object({
  userId: id(),
  userPublicKey: PublicKeyJwkSchema,
  devicePublicKey: PublicKeyJwkSchema,
  issuedAt: timestamp(),
  signature: signature(),
});

/** Présence d'un nœud dans le lobby : ce qu'il faut savoir pour lui proposer une connexion. */
export const PresenceEntrySchema = z.object({
  nodeId: id(),
  /**
   * Identifiant de l'instance qui publie, renouvelé à chaque démarrage. Permet de reconnaître un
   * nœud revenu sous le même `nodeId` (onglet rechargé) alors que l'ancien lien n'est pas encore
   * détecté comme mort.
   */
  instanceId: id(),
  /** Utilisateur du nœud : certificat et profil signés par la clé utilisateur. */
  user: PlexusUserSchema,
  /** Connexions directes que le nœud peut encore accepter. */
  freeSlots: count(),
  publishedAt: timestamp(),
  /** Clé publique du nœud : `nodeId` doit en être l'empreinte. */
  publicKey: PublicKeyJwkSchema,
  /** Signature des champs ci-dessus par la clé du nœud. */
  signature: signature(),
});

/**
 * Message de signalisation WebRTC adressé d'un nœud à un autre, par le lobby ou le maillage. Les
 * invitations que porte l'application ont leurs propres formats (`signaling/invitation.ts`).
 * Une offre ne sert qu'à une seule paire : `sessionId` relie l'offre à sa réponse.
 */
export const SignalMessageSchema = z.object({
  from: id(),
  fromInstanceId: id(),
  /** Utilisateur de l'émetteur, vérifié avant toute connexion (`acceptPeer`). */
  fromUser: PlexusUserSchema,
  to: id(),
  sessionId: id(),
  kind: z.enum(["offer", "answer", "reject"]),
  sdp: z.optional(text(65_536)),
  sentAt: timestamp(),
  /** Clé publique de l'émetteur : `from` doit en être l'empreinte. */
  publicKey: PublicKeyJwkSchema,
  /**
   * Signature par l'émetteur. Elle couvre le SDP, donc l'empreinte DTLS du canal WebRTC : un lobby
   * malveillant ne peut pas s'interposer entre deux nœuds.
   */
  signature: signature(),
});

/** Présentations sur un lien ouvert par une invitation minimale (`signaling/identify.ts`). */
export const LinkFrameSchema = z.discriminatedUnion("link", [
  z.object({
    link: z.literal("identity"),
    from: id(),
    fromInstanceId: id(),
    fromUser: PlexusUserSchema,
    publicKey: PublicKeyJwkSchema,
    /** Couvre l'offre et la réponse qui ont ouvert le lien, donc les empreintes DTLS du canal. */
    signature: signature(),
  }),
  z.object({ link: z.literal("ready") }),
]);

/**
 * Annonce de joignabilité émise et signée par la destination elle-même. Les relais la propagent
 * sans pouvoir la modifier : ils ne peuvent ni inventer une destination, ni prétendre à une route
 * plus fraîche que ce que la destination a signé.
 */
export const RouteAdvertSchema = z.object({
  nodeId: id(),
  /** Utilisateur auquel appartient le nœud : certificat et profil signés par sa clé. */
  user: PlexusUserSchema,
  publicKey: PublicKeyJwkSchema,
  /** Croissant pour une même destination, y compris d'un redémarrage à l'autre. */
  seq: z.number(),
  /** Débit que la destination accepte de chaque utilisateur : l'émetteur règle le sien dessus. */
  limits: z.optional(AnnouncedLimitsSchema),
  /** Connexions directes que la destination peut encore accepter (signalisation par le maillage). */
  freeSlots: z.optional(count()),
  issuedAt: timestamp(),
  signature: signature(),
});

/** Route telle qu'un voisin l'annonce : distance depuis lui (0 = lui-même). */
export const RouteOfferSchema = z.object({
  advert: RouteAdvertSchema,
  distance: count(),
});

/** Trame de contrôle du routage, échangée seulement entre voisins directs. */
export const ControlFrameSchema = z.discriminatedUnion("control", [
  z.object({
    control: z.literal("routes"),
    offers: z.array(RouteOfferSchema).check(z.maxLength(MAX_ROUTES_PER_FRAME)),
  }),
  z.object({
    control: z.literal("withdraw"),
    nodeIds: z.array(id()).check(z.maxLength(MAX_ROUTES_PER_FRAME)),
  }),
  /** Tu dépasses ma limite : n'envoie plus rien par moi avant `retryAfter` millisecondes. */
  z.object({
    control: z.literal("slowDown"),
    retryAfter: z.int().check(z.minimum(0), z.maximum(MAX_SLOW_DOWN_MS)),
  }),
  /** À l'ouverture du lien : ce que ce voisin accepte de moi, propre à ce lien. */
  z.object({
    control: z.literal("limits"),
    perLink: z.object({ messages: rate(), burst: z.optional(rate()), bytes: rate() }),
    broadcasts: AnnouncedRateSchema,
    /** Mes limites par origine pour ton utilisateur, quand je lui accorde une surcharge. */
    origin: z.optional(AnnouncedLimitsSchema),
  }),
]);

export const StampsSchema = z.object({
  from: id(),
  /** Identifiant du destinataire, ou `"broadcast"`. */
  to: id(),
  type: text(256),
  requestId: z.optional(id()),
  replyTo: z.optional(id()),
  /** Présent sur une réponse : la requête a échoué côté distant, `body` décrit l'erreur. */
  error: z.optional(z.boolean()),
  /**
   * Identifiant logique choisi par l'application : les copies d'un même envoi (même `dedupId`,
   * même type, même utilisateur émetteur) ne sont livrées qu'une fois à chaque destinataire.
   */
  dedupId: z.optional(id()),
});

/** « J'ai reçu ce message de `from` » : signé par le relais `nodeId`. */
export const HopAttestationSchema = z.object({
  nodeId: id(),
  /** Pair direct qui a remis le message au relais : l'émetteur ou le relais précédent. */
  from: id(),
  /** Clé du relais, dont `nodeId` doit être l'empreinte. */
  publicKey: PublicKeyJwkSchema,
  /** Signature sur le `msgId`, la signature précédente de la chaîne, `from` et `nodeId`. */
  signature: signature(),
});

/** Corps chiffré pour le destinataire (ECIES : ECDH éphémère, HKDF-SHA-256, AES-256-GCM). */
export const SealedBodySchema = z.object({
  /** Clé publique éphémère de l'émetteur, propre à ce message. */
  epk: PublicKeyJwkSchema,
  /** Vecteur d'initialisation AES-GCM, base64url. */
  iv: text(32),
  /** Corps chiffré et son étiquette d'authentification, base64url. */
  ct: z.string(),
});

export const PlexusEnvelopeSchema = z.object({
  msgId: id(),
  /** Nombre maximal de sauts (liens traversés). Hors signature. */
  maxHops: count(),
  /**
   * Attestations des relais, dans l'ordre de passage (l'émetteur n'y figure pas). Chacune est
   * signée par son relais et chaînée à la précédente : un relais ne peut pas s'effacer du chemin.
   * Bornée par le plafond de sauts des nœuds (`maxHops`, 16 par défaut) ; au-delà, rejet ici.
   */
  hops: z.array(HopAttestationSchema).check(z.maxLength(256)),
  emitAt: timestamp(),
  stamps: StampsSchema,
  /**
   * Corps en clair : seulement pour un `broadcast`. Absent du JSON quand il vaut `undefined` ;
   * signé comme `null`.
   */
  body: z.optional(z.unknown()),
  /** Corps chiffré pour le destinataire : obligatoire pour un message adressé à un nœud. */
  sealed: z.optional(SealedBodySchema),
  /**
   * Nœuds que l'émetteur veut éviter. Signée avec le message : un relais ne peut pas la retirer.
   * Les relais honnêtes n'inondent pas ces nœuds ; le destinataire vérifie qu'ils n'ont pas été
   * traversés. Visible de tous les nœuds du chemin.
   */
  avoid: z.optional(z.array(id()).check(z.maxLength(MAX_AVOID))),
  /**
   * Clé publique de l'émetteur, dont `stamps.from` doit être l'empreinte : un nœud qui n'a pas
   * encore reçu l'annonce de route de l'émetteur peut quand même vérifier la signature.
   */
  publicKey: PublicKeyJwkSchema,
  /** Signature de l'émetteur d'origine (`stamps.from`) sur tout le reste. */
  signature: signature(),
});

/** Sauvegarde d'identité chiffrée par phrase de passe (PBKDF2-SHA-256 → AES-256-GCM). */
export const IdentityBackupSchema = z.object({
  format: z.literal("plexus-identity"),
  v: z.literal(1),
  nodeId: id(),
  publicKey: PublicKeyJwkSchema,
  iterations: z.int().check(z.minimum(1)),
  salt: text(256),
  /** IV + clé PKCS#8 chiffrée, en base64 (format `AESVault`). */
  data: text(4_096),
});
