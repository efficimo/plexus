import { DeferredPromise } from "@efficimo/deferred-promise";
import { PlexusStateError } from "../errors.js";
import { importIdentityBackup } from "../identity/backup.js";
import type { DeviceDelegation } from "../identity/device.js";
import type { PlexusIdentity } from "../identity/PlexusIdentity.js";
import { type DetectedIdentityStore, detectIdentityStore } from "../identity/stores/detect.js";
import type { KeyValueStorage } from "../identity/stores/EncryptedIdentityStore.js";
import { type IdentityStore, loadOrCreateIdentity } from "../identity/stores/IdentityStore.js";
import { MemoryIdentityStore } from "../identity/stores/MemoryIdentityStore.js";
import { createPlexusUser, type PlexusUser, type UserMetadata } from "../identity/user.js";
import type { Lobby } from "../lobby/Lobby.js";
import { Plexus } from "../Plexus.js";
import type { RateOptions } from "../rate/limits.js";
import { browserTabs, type TabEnvironment } from "../tabs/environment.js";
import { GatewayHost } from "../tabs/GatewayHost.js";
import { SatellitePort } from "../tabs/SatellitePort.js";
import { type TabJoin, TabPort, TabTakeoverError } from "../tabs/TabPort.js";
import type { PeerTransport } from "../transport/PeerTransport.js";
import type { PlexusConfig } from "../types.js";
import { DeviceDelegationSchema, PlexusUserSchema } from "../wire.js";
import { certifyByDelegation, redeemInvite } from "./devices.js";
import { Mesh, type StorageModes } from "./Mesh.js";
import type { SeenOptions } from "./seen.js";
import { cacheSeenStorage, type SeenStorage } from "./seenStore.js";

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
  /** Proposer des liens directs par le maillage, sans passer par le lobby (défaut : `true`). */
  meshSignaling?: boolean;
  /** Code court à comparer avec celui de l'invitant (option `confirm` de `inviteDevice`). */
  onInviteCode?: (code: string) => void;
  /** Contrôle d'accès : appelé avant d'ouvrir un lien direct. Défaut : tout pair authentifié. */
  accept?: PlexusConfig["acceptPeer"];
  /** Nœuds à éviter par défaut pour chaque envoi. */
  avoid?: string[];
  /**
   * Carnet des utilisateurs vus (`mesh.seen`). Défaut : actif, 500 utilisateurs, 30 jours, rangé
   * dans IndexedDB (`<namespace>-seen`) sauf avec `identity.store: "memory"`.
   * `false` : `seen` ne contient que les utilisateurs en ligne.
   */
  seen?: false | SeenOptions;
  /** Un `PeerTransport`, ou les serveurs ICE du transport WebRTC par défaut. */
  transport?: PeerTransport | { iceServers?: RTCIceServer[] };
  /**
   * `rate` : limites de débit par voisin direct et par utilisateur émetteur — un preset
   * (`"balanced"` par défaut, `"strict"`, `"trusted"`, `"realtime"`), un preset surchargé champ par
   * champ, ou `false`. Voir `docs/rate-limit.md`.
   */
  limits?: { maxDirect?: number; maxHops?: number; rate?: RateOptions };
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
  return lockWith(environment, name, true);
}

/** Attend le verrou, puis le garde jusqu'à l'appel de la fonction retournée. */
async function holdLock(environment: TabEnvironment, name: string): Promise<() => void> {
  return (await lockWith(environment, name, false)) as () => void;
}

function lockWith(
  environment: TabEnvironment,
  name: string,
  ifAvailable: boolean,
): Promise<(() => void) | undefined> {
  return new Promise((resolve, reject) => {
    // Le verrou est gardé tant que `held` n'est pas résolue.
    const held = new DeferredPromise<void>();
    environment
      .lock(name, { ifAvailable }, (granted) => {
        if (!granted) {
          resolve(undefined);
          return;
        }
        resolve(() => held.resolve());
        return held;
      })
      .catch(reject);
  });
}

/** Le carnet est rangé dans IndexedDB (`<namespace>-seen`), sauf en mémoire ou s'il est coupé. */
function seenStorageFor(options: ConnectOptions): SeenStorage | undefined {
  const identity = options.identity ?? {};
  if (options.seen === false || identity.store === "memory") return undefined;
  if (typeof indexedDB === "undefined") return undefined;
  return cacheSeenStorage(`${identity.namespace ?? "plexus"}-seen`);
}

/** Voir `Plexus.connect`. */
export async function connect(
  lobby: Lobby | undefined,
  options: ConnectOptions = {},
): Promise<Mesh> {
  const environment = tabEnvironment(options);
  if (!environment) {
    const node = await startNode(lobby, options);
    const mesh = new Mesh(node.plexus, {
      userIdentity: node.userIdentity,
      avoid: options.avoid,
      seen: options.seen,
      seenStorage: seenStorageFor(options),
      storage: node.storage,
    });
    await node.plexus.join();
    return mesh;
  }
  return connectTab(lobby, environment, options);
}

/**
 * Un onglet d'un navigateur dont les onglets partagent un nœud. Il garde son propre verrou tant
 * qu'il vit, puis porte le nœud si aucun onglet ne le fait (`gateway`), ou passe par celui qui le
 * porte (`satellite`) — et le reprend si cet onglet-là se ferme.
 */
async function connectTab(
  lobby: Lobby | undefined,
  environment: TabEnvironment,
  options: ConnectOptions,
): Promise<Mesh> {
  const identityOptions = options.identity ?? {};
  const namespace = identityOptions.namespace ?? "plexus";
  const tab = { namespace, tabId: crypto.randomUUID(), startedAt: Date.now() };
  const releaseTab = await holdLock(environment, `${namespace}-tab-${tab.tabId}`);
  const timeoutMs = (options.timing?.enrollTimeoutMs ?? 30_000) + 15_000;

  let first: { storage: StorageModes; userIdentity?: PlexusIdentity } | undefined;
  let port: TabPort | undefined;
  const join: TabJoin = async (lost) => {
    const release = await tryLock(environment, `${namespace}-gateway`);
    if (!release) {
      const satellite = await SatellitePort.connect(environment, {
        ...tab,
        timeoutMs,
        onLost: lost,
      });
      if (!first) {
        try {
          first = await satelliteKeys(satellite, tab.namespace, options);
        } catch (error) {
          await satellite.leave();
          throw error;
        }
      }
      return { role: "satellite", port: satellite, link: satellite.link };
    }
    try {
      if (first && !first.userIdentity && first.storage.user !== "invited") {
        throw new TabTakeoverError(
          "This tab cannot take over the browser's node: it does not hold the user key",
        );
      }
      // Reprise : ni invitation ni restauration, la clé utilisateur déjà chargée, et le profil
      // tel qu'il est devenu.
      const node = await startNode(
        lobby,
        first
          ? {
              ...options,
              identity: { ...identityOptions, user: first.userIdentity },
              invite: undefined,
              restore: undefined,
              profile: port?.user.profile.metadata ?? options.profile,
            }
          : options,
        true,
      );
      first ??= node;
      const host = new GatewayHost(node.plexus, environment, {
        ...tab,
        storage: node.storage,
        onClose: release,
      });
      try {
        await node.plexus.join();
      } catch (error) {
        await host.close();
        throw error;
      }
      return { role: "gateway", port: host.port, link: host.link, plexus: node.plexus };
    } catch (error) {
      release();
      throw error;
    }
  };

  try {
    port = await TabPort.open(join, releaseTab);
  } catch (error) {
    releaseTab();
    throw error;
  }
  const opened = port;
  const keys = first as NonNullable<typeof first>;
  return new Mesh(opened, {
    userIdentity: keys.userIdentity,
    avoid: options.avoid,
    seen: options.seen,
    seenStorage: seenStorageFor(options),
    storage: keys.storage,
    tabs: opened.link,
    plexus: () => opened.plexus,
  });
}

/** Clés d'un onglet satellite : jamais créées ici, c'est le gateway qui les crée. */
async function satelliteKeys(
  port: SatellitePort,
  namespace: string,
  options: ConnectOptions,
): Promise<{ storage: StorageModes; userIdentity?: PlexusIdentity }> {
  if (options.invite || options.restore) {
    throw new PlexusStateError(
      `Another tab already runs this browser's node (namespace "${namespace}"): close it first`,
    );
  }
  const identityOptions = options.identity ?? {};
  let userIdentity = identityOptions.user;
  const storage = { ...port.storage } as StorageModes;
  if (userIdentity) storage.user = "provided";
  else if (identityOptions.store !== "memory" && storage.user !== "invited") {
    const users = await storeFor(`${namespace}-user`, identityOptions);
    userIdentity = (await users.store.load()) ?? undefined;
  }
  if (userIdentity && userIdentity.nodeId !== port.userId) {
    throw new PlexusStateError("This tab's user key is not the user of this browser's node");
  }
  return { storage, userIdentity };
}

interface NodeStart {
  plexus: Plexus;
  userIdentity?: PlexusIdentity;
  storage: StorageModes;
}

/**
 * Le nœud de cet onglet (pas encore joint) : le sien, ou celui du navigateur que cet onglet porte
 * (`browserNode`).
 */
async function startNode(
  lobby: Lobby | undefined,
  options: ConnectOptions,
  browserNode = false,
): Promise<NodeStart> {
  const identityOptions = options.identity ?? {};
  const namespace = identityOptions.namespace ?? "plexus";
  const storage: StorageModes = { user: "provided", node: "provided" };
  const kv = storageFor(identityOptions);
  const delegationKey = `${namespace}-delegation`;
  const timeoutMs = options.timing?.enrollTimeoutMs ?? 30_000;

  // Création des clés sérialisée entre onglets, quel que soit le mode des onglets.
  const locks = typeof options.tabs === "object" ? options.tabs : browserTabs();
  const loadOrCreate = (dbName: string, store: IdentityStore, exportable?: boolean) =>
    loadOrCreateIdentity(store, {
      ...(exportable && { exportable }),
      lock:
        locks &&
        ((create) => locks.lock(`${dbName}-create`, {}, () => create()) as Promise<PlexusIdentity>),
    });

  let identity = identityOptions.node;
  if (!identity) {
    // Une clé pour tout le navigateur si ses onglets partagent le nœud ; sinon, une par onglet.
    const dbName = browserNode ? `${namespace}-node` : `${namespace}-node-${tabKey()}`;
    const nodes = await storeFor(dbName, identityOptions);
    storage.node = nodes.mode;
    identity = await loadOrCreate(dbName, nodes.store);
  }
  const nodeIdentity = identity;
  const certificateKey = `${namespace}-certificate-${nodeIdentity.nodeId}`;

  const transport = options.transport;
  const base = {
    identity: nodeIdentity,
    lobby,
    ...(options.meshSignaling !== undefined && { meshSignaling: options.meshSignaling }),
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
    loadOrCreate(
      `${namespace}-device`,
      (await storeFor(`${namespace}-device`, identityOptions)).store,
    );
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
        userIdentity = await loadOrCreate(`${namespace}-user`, users.store, true);
        storage.user = users.mode;
      }
    }
  }

  const plexus = new Plexus({
    ...base,
    // Un appareil invité range son certificat, profil compris : sans cette réécriture, il
    // repartirait du profil de l'invitation à chaque démarrage.
    onUserChange: invited ? remember : undefined,
    user:
      invited ??
      (await createPlexusUser(userIdentity as PlexusIdentity, nodeIdentity, options.profile ?? {})),
  });
  return { plexus, userIdentity, storage };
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
