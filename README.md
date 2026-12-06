# @efficimo/plexus

> **Statut : expérimental.** La bibliothèque est en cours d'implémentation : l'API décrite ci-dessous
> n'est pas encore entièrement fonctionnelle et peut changer sans préavis. Ne pas utiliser en production.

Distributed WebRTC mesh network — distance-vector routing between browser tabs and machines. Each node knows only its direct neighbours and what they report; together they know everything.

This repository also contains [`@efficimo/constellation`](./packages/constellation), a React component library for visualising a Plexus mesh in real time.

---

## Packages

| Package                                               | Description                                       |
| ----------------------------------------------------- | ------------------------------------------------- |
| [`@efficimo/plexus`](./packages/plexus)               | Core mesh library — WebRTC, routing, beacons      |
| [`@efficimo/constellation`](./packages/constellation) | React components — graph, node cards, message log |

---

## Prerequisites

| Tool                    | Version    | Purpose                       |
| ----------------------- | ---------- | ----------------------------- |
| Node.js                 | ≥ 18       | All packages                  |
| npm                     | ≥ 8        | Workspace management          |
| Docker + Docker Compose | any recent | Local lobby server (dev only) |

---

## Install

Clone the repo and install all workspace dependencies in one command:

```bash
git clone https://github.com/efficimo/plexus.git
cd plexus
npm install
```

`npm install` at the root installs dependencies for every workspace (`packages/*`, `demo`, `local-lobby`) and creates symlinks so local packages (`@efficimo/plexus`, `@efficimo/constellation`) resolve to their source directly.

---

## Development — local mode

The local lobby is a plain Node.js HTTP server that implements the `BeaconProvider` REST API. Start it via Docker Compose, then run the demo.

### 1. Start the local lobby

```bash
docker compose up -d
# → lobby available at http://localhost:3000
```

To rebuild automatically on every change in `local-lobby/src/`:

```bash
docker compose watch
```

To check logs:

```bash
docker compose logs -f lobby
```

### 2. Start the demo

The demo resolves `@efficimo/plexus` and `@efficimo/constellation` on their sources: no build needed.

```bash
npm run dev -w demo
# → http://localhost:5173
```

Open the URL in **multiple tabs or browsers on the same machine** and click "Rejoindre la constellation" in each. The nodes will discover each other via the local lobby and connect peer-to-peer via WebRTC.

Tabs of the same browser share one user key: each tab is a node of the same user, and renaming
publishes a new signed profile to the mesh. Add `?maxDirect=2` to the URL to cap direct links: with four tabs, the nodes form a ring and each
one reaches the opposite node through a relay (`relayé`, `via …`).

> The local lobby uses `HttpBeacon` — no encryption, no credentials. It is meant for local development only.

---

## Using the library

### What works today

| Feature                                                                                    | Status     |
| ------------------------------------------------------------------------------------------ | ---------- |
| Discovery through a lobby (`BeaconProvider`), addressed WebRTC signalling                  | ✅         |
| Direct WebRTC connections, reconnection of a restarted peer                                | ✅         |
| `send` / `broadcast` / `request`, directly or through relays                               | ✅         |
| Multi-hop routing (distance-vector, route adverts signed by the destination)               | ✅         |
| Messages signed by their sender, replay protection, `acceptPeer` access control            | ✅         |
| Relays sign their passage; signed list of nodes to avoid, checked on arrival               | ✅         |
| Signed end-to-end acknowledgements, neighbour reputation (black-hole defence)              | ⏳ planned |
| One gateway per browser (tab election)                                                     | ⏳ planned |
| Cryptographic identity (`nodeId` = public key fingerprint), signed presence and signalling | ✅         |
| Users: `userId` = user key fingerprint, certified nodes, signed public profile             | ✅         |
| End-to-end encryption of addressed messages, even through relays                           | ✅         |

### Install

`@efficimo/observable` is a peer dependency of `@efficimo/plexus`:

```bash
npm install @efficimo/plexus @efficimo/observable
# React components (optional)
npm install @efficimo/constellation react
```

### Basic usage

```typescript
import {
  createPlexusUser,
  detectIdentityStore,
  HttpBeacon,
  loadOrCreateIdentity,
  Plexus,
} from "@efficimo/plexus";

// The user's key (shared by their devices) and this node's key (see "Identity" below)
const userIdentity = await loadOrCreateIdentity(
  (await detectIdentityStore({ dbName: "plexus-user" })).store,
  { exportable: true },
);
const identity = await loadOrCreateIdentity((await detectIdentityStore()).store);

const node = new Plexus({
  identity,
  // The user certifies this node and signs their public profile
  user: await createPlexusUser(userIdentity, identity, { name: "Architecte-Kaito" }),
  beacon: new HttpBeacon({ url: "http://localhost:3000" }),
});

// Reactive state — `subscribe` emits the current value immediately
node.nodes.subscribe((nodes) => console.log("Pairs :", Object.keys(nodes)));
node.capacity.subscribe(({ freeSlots, maxDirect }) => console.log(`${freeSlots}/${maxDirect}`));

// Events
node.onPeerConnected.subscribe(({ nodeId, userId }) => console.log(`+ ${userId} (${nodeId})`));
node.onPeerLost.subscribe(({ nodeId, reason }) => console.log(`- ${nodeId} : ${reason}`));
node.onMessageReceived.subscribe(({ stamps, body }) => console.log(stamps.from, stamps.type, body));
node.onError.subscribe(({ context, error }) => console.warn(context, error));

await node.join();

// To any node, directly or through relays. Waits up to `pendingTtlMs` (30 s) for a route,
// then rejects with PlexusNoRouteError
await node.send({ to: "e5f6a7b8", type: "HELLO", body: { text: "Salut !" } });

// To the whole mesh, relayed hop by hop, delivered once per node.
// Returns how many direct peers were reached
await node.broadcast({ type: "SYNC", body: {} });

// Request / response
node.onRequest.subscribe(({ stamps, body, reply, fail }) => {
  if (stamps.type === "FETCH_DATA") reply({ data: "..." });
  else fail({ error: "unknown request" }); // rejects with PlexusRemoteError on the caller side
});
const result = await node.request({ to: "e5f6a7b8", type: "FETCH_DATA", body: { id: 42 } });

await node.leave();
```

A node that comes back with the same identity (reloaded tab) replaces its previous connection
automatically.

### Routing and access control

Each node opens at most `maxDirect` direct links and reaches the others through relays.
`node.nodes` lists both: `state: "connected"` for direct peers, `state: "routed"` with `distance`
and `via` (the next hop) for the others.

- Every node periodically signs a **route advert** (`routeAdvertIntervalMs`, 10 s) carrying an
  increasing sequence number. Relays propagate it but cannot forge a destination or a fresher
  route; a route not refreshed for three intervals expires.
- Every message is **signed by its original sender**; relays can neither alter it nor speak for
  someone else. A message already seen, or whose timestamp is outside `replayWindowMs` (5 min),
  is rejected. Rejections are reported on `onError`, every dropped message on `onMessageDropped`.
- Every message addressed to a node (`send`, `request` and its response) is **encrypted end to
  end** for that node's key (ephemeral ECDH, HKDF, AES-GCM): relays only see the header — sender,
  recipient, type, timestamps. Nothing to configure: the node key that signs also decrypts.
  A `broadcast` has no single recipient and stays readable by the whole mesh.
- `acceptPeer` decides who may open a direct link with the node — the hook for an allow-list.
  The candidate carries its verified `userId`, so the list can name users rather than devices:

```typescript
const team = new Set(["a1b2c3…", "d4e5f6…"]); // userIds of trusted users
const node = new Plexus({
  identity,
  user,
  beacon,
  acceptPeer: ({ userId }) => team.has(userId),
});
```

#### Nodes to avoid, accountable relays

Every relay signs its passage: "I received this message from that peer". Attestations are chained,
and the last one must name the direct peer that hands the message over, so a relay cannot hide
from the path. The receiver gets the verified path, and the sender can list nodes it does not want
its message to cross:

```typescript
await node.send({ to, type: "SECRET", body, avoid: [suspiciousNodeId] }); // also request / broadcast

node.onMessageReceived.subscribe(({ route }) => {
  route.path; // relays crossed, in order (verified)
  route.avoid; // nodes the sender wanted to avoid (signed: relays cannot remove the list)
  route.crossed; // the ones crossed anyway
});
node.onRouteViolation.subscribe(({ envelope, route }) => console.warn(route.crossed));
```

Routing stays hop by hop (no source routing): honest relays do not flood a broadcast to an
avoided node, but a unicast follows the routing table. A crossed node is reported, not blocked;
the message is still delivered. Replies reuse the request's `avoid` list. The list is readable by
every node on the path, which tells them whom the sender distrusts.

A relay can still lie about distances or silently drop what it relays; see
[the threat model](./docs/threat-model.md) for what is planned against it.

### Identity

#### Users and nodes

A **user** owns a key pair; their `userId` is its fingerprint. Each of their **nodes** (a tab, a
device) has its own key pair and a **certificate** signed by the user key: "this node is mine".
The user key also signs a **profile**: free JSON metadata (`name`, avatar, role…, up to 2 KB).
Anyone can read a profile; nobody can forge one, nor claim someone else's `userId`.

```typescript
import { createPlexusUser, signProfile } from "@efficimo/plexus";

const user = await createPlexusUser(userIdentity, nodeIdentity, { name: "Kaito" });
const node = new Plexus({ identity: nodeIdentity, user, beacon });

// Later: publish new metadata, without restarting
await node.updateProfile(await signProfile(userIdentity, { name: "Kaito", status: "away" }));

node.users.subscribe((users) => {
  for (const { userId, metadata, nodeIds } of Object.values(users)) {
    console.log(metadata.name, userId, `${nodeIds.length} node(s)`);
  }
});
node.onMessageReceived.subscribe(({ user, body }) => console.log(user?.metadata.name, body));
```

Certificates and profiles travel in presence entries, signalling and route adverts, and are
verified on arrival; `node.nodes` gives each node's `userId` and `metadata`, the most recent
profile winning. No need for several devices? Use the same identity for both:
`createPlexusUser(identity, identity, metadata)` (then `userId === nodeId`).

The user key is the one to back up (see below); a node key can stay non-exportable and be
re-created, then certified again. A certificate cannot be revoked yet: a lost device stays
certified until the user key is replaced.

#### Keys and storage

Each key is one P-256 key pair, used both to sign (ECDSA) and to agree on shared secrets (ECDH).
A node's `nodeId` (or a user's `userId`) is the SHA-256 fingerprint of the public key, so it cannot
be claimed without the private key. Presence entries and WebRTC signalling messages are signed; signalling signatures cover
the SDP, hence the DTLS fingerprint, so a malicious lobby cannot sit between two nodes.

Private keys are imported **non-extractable**: scripts can use them, never read them.

| Store                    | Where                                                                  | Survives "clear site data" | Notes                                             |
| ------------------------ | ---------------------------------------------------------------------- | -------------------------- | ------------------------------------------------- |
| `IndexedDbIdentityStore` | IndexedDB, keys kept as `CryptoKey`                                    | No                         | Default in browsers; asks for persistent storage  |
| `EncryptedIdentityStore` | `localStorage` (or any key-value storage), encrypted with a passphrase | No                         | Fallback where IndexedDB cannot hold `CryptoKey`s |
| `MemoryIdentityStore`    | Memory                                                                 | No                         | Tests, last resort                                |

`detectIdentityStore({ passphrase })` really tests IndexedDB and falls back to the encrypted store
(if a passphrase is given), then to memory. Nothing is Chromium-specific.

Nothing stored by the origin survives a manual clear: to keep an identity, or move it to another
device, create it **exportable** and save a passphrase-encrypted backup outside the browser:

```typescript
import { exportIdentityBackup, importIdentityBackup, PlexusIdentity } from "@efficimo/plexus";

const identity = await PlexusIdentity.generate({ exportable: true }); // decided once, at creation
const backup = await exportIdentityBackup(identity, "passphrase"); // JSON: PBKDF2 + AES-GCM
// ... download it, then on the other device:
const restored = await importIdentityBackup(backup, "passphrase", { exportable: true });
await store.save(restored);
```

### Custom BeaconProvider

The lobby only bootstraps the mesh: presence of the nodes, and a mailbox for WebRTC signalling.

```typescript
import type { BeaconProvider, PresenceEntry, SignalMessage } from "@efficimo/plexus";

class MyBeacon implements BeaconProvider {
  async announce(entry: PresenceEntry) {
    /* publish or refresh; expire stale entries */
  }
  async withdraw(nodeId: string) {
    /* ... */
  }
  async list(): Promise<PresenceEntry[]> {
    return [];
  }
  async signal(message: SignalMessage) {
    /* store in the inbox of message.to */
  }
  async drainSignals(nodeId: string): Promise<SignalMessage[]> {
    return []; /* read AND delete */
  }
}
```

Nodes do not trust the lobby: every presence entry and signal is checked against its schema
(`PresenceEntrySchema`, `SignalMessageSchema`) and its signature. The wire-format schemas
([Zod Mini](https://zod.dev/packages/mini)) are exported, along with the types inferred from them.

### React visualisation

```tsx
import { ConstellationGraph, MessageLog, useCapacity, useNodes } from "@efficimo/constellation";

function App({ node }) {
  return (
    <>
      <ConstellationGraph node={node} />
      <MessageLog node={node} maxEntries={100} />
    </>
  );
}

function MeshStatus({ node }) {
  const nodes = useNodes(node);
  const { freeSlots } = useCapacity(node);
  return (
    <p>
      {Object.keys(nodes).length} pairs — {freeSlots} slots libres
    </p>
  );
}
```

### Testing without network

`MemoryBeacon` and `MemoryTransport` run a whole mesh in memory:

```typescript
import {
  MemoryBeacon,
  MemoryNetwork,
  MemoryTransport,
  Plexus,
  PlexusIdentity,
  createPlexusUser,
} from "@efficimo/plexus";

const beacon = new MemoryBeacon();
const network = new MemoryNetwork();
const create = async (name: string) => {
  const identity = await PlexusIdentity.generate();
  return new Plexus({
    identity,
    user: await createPlexusUser(identity, identity, { name }),
    beacon,
    transport: new MemoryTransport(network, identity.nodeId),
  });
};

await (await create("a")).join();
await (await create("b")).join();
```

In Node, real WebRTC works with the `node-datachannel` polyfill:
`new WebRtcTransport({ RTCPeerConnection })` with `RTCPeerConnection` from `node-datachannel/polyfill`.

---

## Build

```bash
# Build both packages
npm run build

# Build a single package
npm run build -w packages/plexus
npm run build -w packages/constellation
```

---

## Publish

Tags trigger the publish workflow automatically:

```bash
# Publish @efficimo/plexus
git tag plexus@0.1.0 && git push --tags

# Publish @efficimo/constellation
git tag constellation@0.1.0 && git push --tags
```

The `NPM_TOKEN` secret must be set in the repository's GitHub Actions settings.

---

## Workspace scripts

| Command             | Description                                      |
| ------------------- | ------------------------------------------------ |
| `npm run build`     | Build all packages                               |
| `npm run test`      | Run tests for `@efficimo/plexus`                 |
| `npm run lint`      | Biome lint across the whole repo                 |
| `npm run format`    | Biome format across the whole repo               |
| `npm run typecheck` | TypeScript check across all workspaces           |
| `npm run dev`       | `docker compose up -d` + `vite dev` for the demo |
