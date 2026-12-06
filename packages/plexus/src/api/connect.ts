import { PlexusStateError } from "../errors.js";
import { importIdentityBackup } from "../identity/backup.js";
import type { DeviceDelegation } from "../identity/device.js";
import type { PlexusIdentity } from "../identity/PlexusIdentity.js";
import { type DetectedIdentityStore, detectIdentityStore } from "../identity/stores/detect.js";
import type { KeyValueStorage } from "../identity/stores/EncryptedIdentityStore.js";
import { loadOrCreateIdentity } from "../identity/stores/IdentityStore.js";
import { MemoryIdentityStore } from "../identity/stores/MemoryIdentityStore.js";
import { createPlexusUser, type PlexusUser, type UserMetadata } from "../identity/user.js";
import type { Lobby } from "../lobby/Lobby.js";
import { Plexus } from "../Plexus.js";
import { browserTabs, type TabEnvironment } from "../tabs/environment.js";
import { GatewayHost } from "../tabs/GatewayHost.js";
import { SatellitePort } from "../tabs/SatellitePort.js";
import type { PeerTransport } from "../transport/PeerTransport.js";
import type { PlexusConfig } from "../types.js";
import { DeviceDelegationSchema, PlexusUserSchema } from "../wire.js";
import { certifyByDelegation, redeemInvite } from "./devices.js";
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
  /**
   * Où garder ce qui n'est pas secret sur un appareil invité : délégation de l'appareil,
   * certificats de ses nœuds. Défaut : `localStorage` (mémoire avec `store: "memory"`).
   */
  storage?: KeyValueStorage;
}

export interface ConnectOptions {
  /** Métadonnées publiques de l'utilisateur (`name`…), signées par sa clé. */
  profile?: UserMetadata;
  identity?: ConnectIdentityOptions;
  /** Restaure la clé utilisateur depuis une sauvegarde (`me.user.exportBackup`) et la range. */
  restore?: { backup: unknown; passphrase: string };
  /**
   * Rejoint l'utilisateur qui a créé cette invitation (`me.user.inviteDevice`), sans recevoir sa
   * clé : l'invitant certifie ce nœud. Les onglets suivants de ce navigateur rejoignent le même
   * utilisateur sans nouvelle invitation. Refusé si ce navigateur détient déjà une clé utilisateur.
   */
  invite?: string;
  /** Code court à comparer avec celui de l'invitant (option `confirm` de `inviteDevice`). */
  onInviteCode?: (code: string) => void;
  /** Contrôle d'accès : appelé avant d'ouvrir un lien direct. Défaut : tout pair authentifié. */
  accept?: PlexusConfig["acceptPeer"];
  /** Nœuds à éviter par défaut pour chaque envoi. */
  avoid?: string[];
  /** Un `PeerTransport`, ou les serveurs ICE du transport WebRTC par défaut. */
  transport?: PeerTransport | { iceServers?: RTCIceServer[] };
  limits?: { maxDirect?: number; maxHops?: number };
  /**
   * `"gateway"` : les onglets du navigateur partagent un nœud, porté par l'un d'eux (Web Locks et
   * `BroadcastChannel` requis). `"independent"` : un nœud par onglet. Un `TabEnvironment`
   * (`MemoryTabs` en test) : `"gateway"` sur cet environnement. Défaut : `"gateway"` si le
   * navigateur le permet et que `connect` garde lui-même la clé de nœud (ni `identity.node`, ni
   * `store: "memory"`), `"independent"` sinon.
   */
  tabs?: "gateway" | "independent" | TabEnvironment;
  timing?: Pick<
    PlexusConfig,
    | "connectTimeoutMs"
    | "retryDelayMs"
    | "requestTimeoutMs"
    | "routeAdvertIntervalMs"
    | "pendingTtlMs"
    | "replayWindowMs"
  > & {
    /** Attente maximale du certificat d'un appareil invité (défaut : 30 s). */
    enrollTimeoutMs?: number;
  };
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

function memoryStorage(): KeyValueStorage {
  const items = new Map<string, string>();
  return {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => void items.set(key, value),
    removeItem: (key) => void items.delete(key),
  };
}

function storageFor(options: ConnectIdentityOptions): KeyValueStorage {
  if (options.storage) return options.storage;
  if (options.store === "memory") return memoryStorage();
  try {
    return globalThis.localStorage ?? memoryStorage();
  } catch {
    return memoryStorage();
  }
}

function readJson(storage: KeyValueStorage, key: string): unknown {
  const text = storage.getItem(key);
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function tabEnvironment(options: ConnectOptions): TabEnvironment | undefined {
  const { tabs, identity = {} } = options;
  if (tabs === "independent") return undefined;
  if (typeof tabs === "object") return tabs;
  const browser = browserTabs();
  if (tabs === "gateway") {
    if (!browser)
      throw new PlexusStateError('tabs: "gateway" needs Web Locks and BroadcastChannel');
    return browser;
  }
  return identity.node || identity.store === "memory" ? undefined : browser;
}

/** Prend le verrou s'il est libre : retourne de quoi le rendre, ou `undefined` s'il est pris. */
function tryLock(environment: TabEnvironment, name: string): Promise<(() => void) | undefined> {
  return new Promise((resolve, reject) => {
    let release!: () => void;
    const held = new Promise<void>((done) => {
      release = done;
    });
    environment
      .lock(name, { ifAvailable: true }, (granted) => {
        if (!granted) {
          resolve(undefined);
          return;
        }
        resolve(release);
        return held;
      })
      .catch(reject);
  });
}

/** Voir `Plexus.connect`. */
export async function connect(lobby: Lobby, options: ConnectOptions = {}): Promise<Mesh> {
  const namespace = options.identity?.namespace ?? "plexus";
  const environment = tabEnvironment(options);
  if (!environment) return connectNode(lobby, options);
  const tab = { namespace, tabId: crypto.randomUUID(), startedAt: Date.now() };
  const release = await tryLock(environment, `${namespace}-gateway`);
  if (!release) return connectSatellite(environment, tab, options);
  try {
    return await connectNode(lobby, options, { environment, release, ...tab });
  } catch (error) {
    release();
    throw error;
  }
}

/** Onglet satellite : passe par le nœud que porte un autre onglet du navigateur. */
async function connectSatellite(
  environment: TabEnvironment,
  tab: { namespace: string; tabId: string; startedAt: number },
  options: ConnectOptions,
): Promise<Mesh> {
  if (options.invite || options.restore) {
    throw new PlexusStateError(
      `Another tab already runs this browser's node (namespace "${tab.namespace}"): close it first`,
    );
  }
  const identityOptions = options.identity ?? {};
  const port = await SatellitePort.connect(environment, {
    ...tab,
    timeoutMs: (options.timing?.enrollTimeoutMs ?? 30_000) + 15_000,
  });
  try {
    // Jamais créée ici : c'est le gateway qui crée la clé utilisateur, s'il y en a une.
    let userIdentity = identityOptions.user;
    const storage = { ...port.storage } as StorageModes;
    if (userIdentity) storage.user = "provided";
    else if (identityOptions.store !== "memory" && storage.user !== "invited") {
      const users = await storeFor(`${tab.namespace}-user`, identityOptions);
      userIdentity = (await users.store.load()) ?? undefined;
    }
    if (userIdentity && userIdentity.nodeId !== port.userId) {
      throw new PlexusStateError("This tab's user key is not the user of this browser's node");
    }
    return new Mesh(port, { userIdentity, avoid: options.avoid, storage, tabs: port.link });
  } catch (error) {
    await port.leave();
    throw error;
  }
}

interface GatewayTab {
  environment: TabEnvironment;
  release(): void;
  namespace: string;
  tabId: string;
  startedAt: number;
}

/** Ce nœud : celui de l'onglet, ou celui du navigateur que cet onglet porte (`gateway`). */
async function connectNode(
  lobby: Lobby,
  options: ConnectOptions,
  gateway?: GatewayTab,
): Promise<Mesh> {
  const identityOptions = options.identity ?? {};
  const namespace = identityOptions.namespace ?? "plexus";
  const storage: StorageModes = { user: "provided", node: "provided" };
  const kv = storageFor(identityOptions);
  const delegationKey = `${namespace}-delegation`;
  const timeoutMs = options.timing?.enrollTimeoutMs ?? 30_000;

  let identity = identityOptions.node;
  if (!identity) {
    // Gateway : une clé pour tout le navigateur ; sinon, une par onglet.
    const dbName = gateway ? `${namespace}-node` : `${namespace}-node-${tabKey()}`;
    const nodes = await storeFor(dbName, identityOptions);
    storage.node = nodes.mode;
    identity = await loadOrCreateIdentity(nodes.store);
  }
  const nodeIdentity = identity;
  const certificateKey = `${namespace}-certificate-${nodeIdentity.nodeId}`;

  const transport = options.transport;
  const base = {
    identity: nodeIdentity,
    lobby,
    ...(isTransport(transport) ? { transport } : { iceServers: transport?.iceServers }),
    acceptPeer: options.accept,
    ...options.limits,
    ...options.timing,
  };
  /** Nœud provisoire (son propre utilisateur), le temps d'obtenir un certificat. */
  const provisionally = async <T>(task: (plexus: Plexus) => Promise<T>): Promise<T> => {
    const provisional = new Plexus({
      ...base,
      user: await createPlexusUser(nodeIdentity, nodeIdentity),
    });
    await provisional.join();
    try {
      return await task(provisional);
    } finally {
      await provisional.leave();
    }
  };
  const deviceKey = async (): Promise<PlexusIdentity> =>
    loadOrCreateIdentity((await storeFor(`${namespace}-device`, identityOptions)).store);
  const remember = (user: PlexusUser) => kv.setItem(certificateKey, JSON.stringify(user));

  let userIdentity = identityOptions.user;
  let invited: PlexusUser | undefined;
  if (!userIdentity) {
    const users = await storeFor(`${namespace}-user`, identityOptions);
    const existing = options.restore ? null : await users.store.load();
    if (options.restore) {
      const { backup, passphrase } = options.restore;
      userIdentity = await importIdentityBackup(backup, passphrase, { exportable: true });
      await users.store.save(userIdentity);
      storage.user = users.mode;
    } else if (options.invite) {
      if (existing) {
        throw new PlexusStateError(
          `This browser already holds a user key (namespace "${namespace}")`,
        );
      }
      const device = await deviceKey();
      const token = options.invite;
      const enrollment = await provisionally((plexus) =>
        redeemInvite(plexus, token, device, { timeoutMs, onCode: options.onInviteCode }),
      );
      kv.setItem(delegationKey, JSON.stringify(enrollment.delegation));
      remember(enrollment.user);
      invited = enrollment.user;
      storage.user = "invited";
    } else if (existing) {
      userIdentity = existing;
      storage.user = users.mode;
    } else {
      const delegation = DeviceDelegationSchema.safeParse(readJson(kv, delegationKey));
      if (delegation.success) {
        invited = savedCertificate(readJson(kv, certificateKey), nodeIdentity, delegation.data);
        if (!invited) {
          const device = await deviceKey();
          invited = await provisionally((plexus) =>
            certifyByDelegation(plexus, delegation.data, device, { timeoutMs }),
          );
          remember(invited);
        }
        storage.user = "invited";
      } else {
        userIdentity = await loadOrCreateIdentity(users.store, { exportable: true });
        storage.user = users.mode;
      }
    }
  }

  const plexus = new Plexus({
    ...base,
    user:
      invited ??
      (await createPlexusUser(userIdentity as PlexusIdentity, nodeIdentity, options.profile ?? {})),
  });
  const host =
    gateway &&
    new GatewayHost(plexus, gateway.environment, {
      namespace: gateway.namespace,
      tabId: gateway.tabId,
      startedAt: gateway.startedAt,
      storage,
      onClose: gateway.release,
    });
  const mesh = new Mesh(host?.port ?? plexus, {
    userIdentity,
    avoid: options.avoid,
    storage,
    tabs: host?.link,
    plexus,
  });
  try {
    await plexus.join();
  } catch (error) {
    await host?.close();
    throw error;
  }
  return mesh;
}

/** Certificat déjà obtenu par ce nœud pour l'utilisateur de la délégation, s'il y en a un. */
function savedCertificate(
  saved: unknown,
  node: PlexusIdentity,
  delegation: DeviceDelegation,
): PlexusUser | undefined {
  const parsed = PlexusUserSchema.safeParse(saved);
  if (!parsed.success) return undefined;
  const { certificate } = parsed.data;
  if (certificate.nodeId !== node.nodeId || certificate.userId !== delegation.userId) {
    return undefined;
  }
  return parsed.data;
}
