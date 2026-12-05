/**
 * Validation des requêtes du lobby (Zod Mini). Le lobby ne vérifie aucune signature : il contrôle
 * seulement la forme de ce qu'il range, les nœuds vérifient le reste. Les champs qu'il ne connaît
 * pas sont conservés tels quels (`looseObject`) : ils peuvent être couverts par une signature.
 */
import * as z from "zod/mini";

const id = () => z.string().check(z.minLength(1), z.maxLength(128));

export const PresenceEntrySchema = z.looseObject({
  nodeId: id(),
  instanceId: id(),
  // Utilisateur (certificat et profil signés) : opaque pour le lobby, vérifié par les nœuds.
  user: z.unknown(),
  freeSlots: z.int().check(z.minimum(0)),
  publishedAt: z.number(),
  // Clé publique et signature : opaques pour le lobby, vérifiées par les nœuds.
  publicKey: z.unknown(),
  signature: z.string(),
});

export const SignalMessageSchema = z.looseObject({
  from: id(),
  fromInstanceId: id(),
  fromUser: z.unknown(),
  to: id(),
  sessionId: id(),
  kind: z.enum(["offer", "answer", "reject"]),
  sdp: z.optional(z.string()),
  sentAt: z.number(),
  publicKey: z.unknown(),
  signature: z.string(),
});

export const WithdrawSchema = z.object({ nodeId: id() });

// Types alignés sur PresenceEntry / SignalMessage de @efficimo/plexus — sans dépendance de build.
export type PresenceEntry = z.infer<typeof PresenceEntrySchema>;
export type SignalMessage = z.infer<typeof SignalMessageSchema>;
