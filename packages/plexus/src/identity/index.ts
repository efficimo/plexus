export type { BackupOptions, IdentityBackup } from "./backup.js";
export { exportIdentityBackup, importIdentityBackup } from "./backup.js";
export type { DeviceDelegation } from "./device.js";
export { delegateDevice, verifyDelegation } from "./device.js";
export type { IdentityKeys, IdentityOptions, PublicKeyJwk } from "./PlexusIdentity.js";
export { PlexusIdentity } from "./PlexusIdentity.js";
export type {
  DetectedIdentityStore,
  DetectIdentityStoreOptions,
  IdentityStoreMode,
} from "./stores/detect.js";
export { detectIdentityStore } from "./stores/detect.js";
export type {
  EncryptedIdentityStoreOptions,
  KeyValueStorage,
} from "./stores/EncryptedIdentityStore.js";
export { EncryptedIdentityStore } from "./stores/EncryptedIdentityStore.js";
export type { IdentityStore } from "./stores/IdentityStore.js";
export { loadOrCreateIdentity } from "./stores/IdentityStore.js";
export type { IndexedDbIdentityStoreOptions } from "./stores/IndexedDbIdentityStore.js";
export { IndexedDbIdentityStore } from "./stores/IndexedDbIdentityStore.js";
export { MemoryIdentityStore } from "./stores/MemoryIdentityStore.js";
export type {
  NodeCertificate,
  PlexusUser,
  UserMetadata,
  UserProfile,
  UserSummary,
} from "./user.js";
export {
  certifyNode,
  createPlexusUser,
  MAX_METADATA_BYTES,
  signProfile,
  UserVerifier,
  verifyProfile,
} from "./user.js";
