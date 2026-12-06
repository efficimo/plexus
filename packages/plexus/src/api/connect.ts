import { importIdentityBackup } from "../identity/backup.js";
import type { PlexusIdentity } from "../identity/PlexusIdentity.js";
import { type DetectedIdentityStore, detectIdentityStore } from "../identity/stores/detect.js";
import { loadOrCreateIdentity } from "../identity/stores/IdentityStore.js";
import { MemoryIdentityStore } from "../identity/stores/MemoryIdentityStore.js";
import { createPlexusUser, type UserMetadata } from "../identity/user.js";
import type { Lobby } from "../lobby/Lobby.js";
import { Plexus } from "../Plexus.js";
import type { PeerTransport } from "../transport/PeerTransport.js";
import type { PlexusConfig } from "../types.js";
import { Mesh, type StorageModes } from "./Mesh.js";

export interface ConnectIdentityOptions {
  /** Clé utilisateur déjà chargée. Défaut : rechargée, ou créée (exportable) et rangée. */
  user?: PlexusIdentity;
  /** Clé de ce nœud déjà chargée. Défaut : rechargée, ou créée et rangée. */
  node?: PlexusIdentity;
  /**
   * `"auto"` (défaut) : IndexedDB, sinon stockage chiffré par `passphrase`, sinon mémoire.
   * `"memory"` : rien n'est gardé (tests, sessions éphémères).
   */
  store?: "auto" | "memory";
  /** Active le repli chiffré si IndexedDB ne peut pas garder les clés. */
  passphrase?: string;
  /** Préfixe des bases IndexedDB (défaut : `plexus`) : `<namespace>-user`, `<namespace>-node-…`. */
  namespace?: string;
}

export interface ConnectOptions {
  /** Métadonnées publiques de l'utilisateur (`name`…), signées par sa clé. */
  profile?: UserMetadata;
  identity?: ConnectIdentityOptions;
  /** Restaure la clé utilisateur depuis une sauvegarde (`me.user.exportBackup`) et la range. */
  restore?: { backup: unknown; passphrase: string };
  /** Contrôle d'accès : appelé avant d'ouvrir un lien direct. Défaut : tout pair authentifié. */
  accept?: PlexusConfig["acceptPeer"];
  /** Nœuds à éviter par défaut pour chaque envoi. */
  avoid?: string[];
  /** Un `PeerTransport`, ou les serveurs ICE du transport WebRTC par défaut. */
  transport?: PeerTransport | { iceServers?: RTCIceServer[] };
  limits?: { maxDirect?: number; maxHops?: number };
  timing?: Pick<
    PlexusConfig,
    | "connectTimeoutMs"
    | "retryDelayMs"
    | "requestTimeoutMs"
    | "routeAdvertIntervalMs"
    | "pendingTtlMs"
    | "replayWindowMs"
  >;
}

const TAB_KEY = "plexus:tab";

/**
 * Clé propre à l'onglet, stable au rechargement : en attendant l'élection d'un gateway par
 * navigateur, chaque onglet est un nœud distinct avec sa propre identité.
 */
function tabKey(): string {
  const random = () => crypto.randomUUID().slice(0, 8);
  try {
    const storage = globalThis.sessionStorage;
    if (!storage) return random();
    const existing = storage.getItem(TAB_KEY);
    if (existing) return existing;
    const created = random();
    storage.setItem(TAB_KEY, created);
    return created;
  } catch {
    return random();
  }
}

async function storeFor(
  dbName: string,
  options: ConnectIdentityOptions,
): Promise<DetectedIdentityStore> {
  if (options.store === "memory") return { store: new MemoryIdentityStore(), mode: "memory" };
  return detectIdentityStore({ dbName, passphrase: options.passphrase });
}

function isTransport(value: ConnectOptions["transport"]): value is PeerTransport {
  return typeof (value as PeerTransport | undefined)?.createOffer === "function";
}

/** Voir `Plexus.connect`. */
export async function connect(lobby: Lobby, options: ConnectOptions = {}): Promise<Mesh> {
  const identityOptions = options.identity ?? {};
  const namespace = identityOptions.namespace ?? "plexus";
  const storage: StorageModes = { user: "provided", node: "provided" };

  let userIdentity = identityOptions.user;
  if (!userIdentity) {
    const users = await storeFor(`${namespace}-user`, identityOptions);
    storage.user = users.mode;
    if (options.restore) {
      const { backup, passphrase } = options.restore;
      userIdentity = await importIdentityBackup(backup, passphrase, { exportable: true });
      await users.store.save(userIdentity);
    } else {
      userIdentity = await loadOrCreateIdentity(users.store, { exportable: true });
    }
  }
  let identity = identityOptions.node;
  if (!identity) {
    const nodes = await storeFor(`${namespace}-node-${tabKey()}`, identityOptions);
    storage.node = nodes.mode;
    identity = await loadOrCreateIdentity(nodes.store);
  }

  const transport = options.transport;
  const plexus = new Plexus({
    identity,
    user: await createPlexusUser(userIdentity, identity, options.profile ?? {}),
    lobby,
    ...(isTransport(transport) ? { transport } : { iceServers: transport?.iceServers }),
    acceptPeer: options.accept,
    ...options.limits,
    ...options.timing,
  });
  const mesh = new Mesh(plexus, { userIdentity, avoid: options.avoid, storage });
  await plexus.join();
  return mesh;
}
