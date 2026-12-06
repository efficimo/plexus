import { type IdentityOptions, PlexusIdentity } from "../PlexusIdentity.js";

/** Où et comment l'identité d'un nœud est conservée entre deux sessions. */
export interface IdentityStore {
  load(): Promise<PlexusIdentity | null>;
  save(identity: PlexusIdentity): Promise<void>;
  clear(): Promise<void>;
}

/**
 * Charge l'identité du stockage, ou en génère une et l'y range. `lock` sérialise la création
 * entre onglets (Web Locks) : sans lui, deux onglets ouverts au premier lancement liraient tous
 * deux un stockage vide et créeraient chacun leur clé, la dernière écrite l'emportant.
 */
export async function loadOrCreateIdentity(
  store: IdentityStore,
  options: IdentityOptions & {
    lock?: (create: () => Promise<PlexusIdentity>) => Promise<PlexusIdentity>;
  } = {},
): Promise<PlexusIdentity> {
  const { lock, ...identityOptions } = options;
  const create = async () => {
    // Relu une fois le verrou obtenu : un autre onglet a pu créer la clé entre-temps.
    const existing = await store.load();
    if (existing) return existing;
    const identity = await PlexusIdentity.generate(identityOptions);
    await store.save(identity);
    return identity;
  };
  return lock ? lock(create) : create();
}
