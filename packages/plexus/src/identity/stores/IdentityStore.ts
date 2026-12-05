import { type IdentityOptions, PlexusIdentity } from "../PlexusIdentity.js";

/** Où et comment l'identité d'un nœud est conservée entre deux sessions. */
export interface IdentityStore {
  load(): Promise<PlexusIdentity | null>;
  save(identity: PlexusIdentity): Promise<void>;
  clear(): Promise<void>;
}

/** Charge l'identité du stockage, ou en génère une et l'y range. */
export async function loadOrCreateIdentity(
  store: IdentityStore,
  options: IdentityOptions = {},
): Promise<PlexusIdentity> {
  const existing = await store.load();
  if (existing) return existing;
  const identity = await PlexusIdentity.generate(options);
  await store.save(identity);
  return identity;
}
