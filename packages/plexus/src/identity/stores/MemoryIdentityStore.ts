import type { PlexusIdentity } from "../PlexusIdentity.js";
import type { IdentityStore } from "./IdentityStore.js";

/** Identité éphémère, perdue à la fermeture. Pour les tests ou en dernier recours. */
export class MemoryIdentityStore implements IdentityStore {
  private identity: PlexusIdentity | null = null;

  async load(): Promise<PlexusIdentity | null> {
    return this.identity;
  }

  async save(identity: PlexusIdentity): Promise<void> {
    this.identity = identity;
  }

  async clear(): Promise<void> {
    this.identity = null;
  }
}
