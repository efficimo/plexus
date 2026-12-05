# @efficimo/plexus

Distributed WebRTC mesh network — distance-vector routing between browser tabs and machines. Each node knows only its direct neighbours and what they report; together they know everything.

This repository also contains [`@efficimo/constellation`](./packages/constellation), a React component library for visualising a Plexus mesh in real time.

---

## Packages

| Package | Description |
|---|---|
| [`@efficimo/plexus`](./packages/plexus) | Core mesh library — WebRTC, routing, beacons |
| [`@efficimo/constellation`](./packages/constellation) | React components — graph, node cards, message log |

---

## Prerequisites

| Tool | Version | Purpose |
|---|---|---|
| Node.js | ≥ 18 | All packages |
| npm | ≥ 8 | Workspace management |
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

To rebuild after a source change in `local-lobby/src/`:

```bash
docker compose up -d --build
```

To check logs:

```bash
docker compose logs -f lobby
```

### 2. Build the lib packages

Required once before starting the demo (the demo imports the built output):

```bash
npm run build
```

### 3. Start the demo

```bash
npm run dev -w demo
# → http://localhost:5173
```

Open the URL in **multiple tabs or browsers on the same machine** and click "Rejoindre la constellation" in each. The nodes will discover each other via the local lobby and connect peer-to-peer via WebRTC.

> The local lobby uses `HttpBeacon` — no encryption, no credentials. For internet use, see GistBeacon below.

---

## Demo — GitHub Pages (GistBeacon)

The GitHub Pages build uses `GistBeacon`: signalling is done via a GitHub Gist, all entries are encrypted with AES-GCM before publication.

### Credentials entered at runtime — nothing is baked into the bundle

When the deployed demo loads, it shows a form asking for three values. **These are never sent to any server other than GitHub.** They stay in your browser session only.

| Field | What to enter |
|---|---|
| **GitHub PAT** | A Personal Access Token with `gist` scope — [create one here](https://github.com/settings/tokens/new?scopes=gist) |
| **Lobby Gist ID** | The ID of a Gist you created to act as the lobby (can be empty, must be writable with your PAT). The ID is the last path segment of the Gist URL: `https://gist.github.com/<user>/<ID>` |
| **Passphrase** | A shared secret communicated out-of-band to the other participants. Only nodes with the same passphrase can decrypt each other's entries. |

### How to set up the lobby Gist

1. Go to [gist.github.com](https://gist.github.com) and create a new Gist with any content (e.g. `{}`).
2. Copy the Gist ID from the URL.
3. Share the Gist ID and your chosen passphrase with participants.

### GitHub Pages deployment

Push to `main` — the `demo.yml` workflow builds and deploys automatically. No environment variables are needed in the repository settings; all sensitive values are entered by users at runtime.

---

## Using the library

### Install

Both packages must be installed. `@efficimo/observable` is a peer dependency of `@efficimo/plexus`:

```bash
npm install @efficimo/plexus @efficimo/observable
```

For the React visualisation components, also install `@efficimo/constellation`:

```bash
npm install @efficimo/constellation
# react and @efficimo/plexus are peer dependencies — install them if not already present
npm install react react-dom @efficimo/plexus @efficimo/observable
```

### Basic usage

```typescript
import { Plexus, GistBeacon, HttpBeacon } from "@efficimo/plexus";

// Generate or restore a persistent node identity
const nodeId = localStorage.getItem("plexus:nodeId")
  ?? Array.from(crypto.getRandomValues(new Uint8Array(8)))
       .map(b => b.toString(16).padStart(2, "0"))
       .join("");
localStorage.setItem("plexus:nodeId", nodeId);

const node = new Plexus({
  identity: { nodeId, userId: "Architecte-Kaito" },
  beacon: new GistBeacon({
    token: "ghp_...",
    lobbyGistId: "abc123",
    passphrase: "ma-phrase-secrete",
  }),
});

// Subscribe to reactive state
node.nodes.subscribe(nodes => console.log("Nœuds connus :", Object.keys(nodes)));
node.capacity.subscribe(({ freeSlots }) => console.log("Slots libres :", freeSlots));

// Subscribe to events
node.onPeerConnected.subscribe(({ nodeId, local }) =>
  console.log(`Pair connecté : ${nodeId} (${local ? "local" : "distant"})`)
);
node.onMessageReceived.subscribe(({ stamps, body }) =>
  console.log(`Message reçu de ${stamps.from} :`, body)
);

// Join the network
await node.join();

// Send a message
await node.send({ to: "nodeId-Bob", type: "HELLO", body: { text: "Salut !" } });

// Broadcast to all nodes
await node.broadcast({ type: "SYNC", body: {} });

// Request/response RPC
const result = await node.request({
  to: "nodeId-Bob",
  type: "FETCH_DATA",
  body: { id: 42 },
  timeout: 5_000,
});

// Answer requests
node.onRequest.subscribe(({ stamps, body, reply }) => {
  if (stamps.type === "FETCH_DATA") {
    reply({ data: "..." });
  }
});

// Leave cleanly
await node.leave();
```

### With the local lobby (development)

```typescript
import { HttpBeacon } from "@efficimo/plexus";

const beacon = new HttpBeacon({ url: "http://localhost:3000" });
// then: new Plexus({ identity, beacon, ... })
```

### Custom BeaconProvider

Implement the `BeaconProvider` interface to use any shared storage as a lobby:

```typescript
import type { BeaconProvider, BeaconEntry } from "@efficimo/plexus";

class MyCustomBeacon implements BeaconProvider {
  async publish(entry: BeaconEntry) { /* ... */ }
  async withdraw(nodeId: string)    { /* ... */ }
  async list()                      { return [] }
  async reply(targetNodeId, sdpAnswer) { /* ... */ }
  async readReplies(nodeId)         { return [] }
  async clearReplies(nodeId)        { /* ... */ }
}
```

### React visualisation

```tsx
import { Plexus } from "@efficimo/plexus";
import { ConstellationGraph, MessageLog } from "@efficimo/constellation";

const node = new Plexus({ /* ... */ });
await node.join();

function App() {
  return (
    <>
      <ConstellationGraph node={node} />
      <MessageLog node={node} maxEntries={100} />
    </>
  );
}
```

Individual hooks are also exported if you build your own UI:

```tsx
import { useNodes, useCapacity, useGatewayState } from "@efficimo/constellation";

function MeshStatus({ node }) {
  const nodes    = useNodes(node);
  const capacity = useCapacity(node);
  const gateway  = useGatewayState(node);

  return (
    <p>
      {Object.keys(nodes).length} nœuds —
      {capacity.freeSlots} slots libres —
      {gateway.isGateway ? "Gateway" : "Satellite"}
    </p>
  );
}
```

### Testing with MemoryBeacon

`MemoryBeacon` ships with the library. Use it in unit tests to avoid any network dependency:

```typescript
import { Plexus, MemoryBeacon } from "@efficimo/plexus";

const shared = new MemoryBeacon(); // one shared instance acts as the lobby

const nodeA = new Plexus({ identity: { nodeId: "a", userId: "A" }, beacon: shared });
const nodeB = new Plexus({ identity: { nodeId: "b", userId: "B" }, beacon: shared });

await nodeA.join();
await nodeB.join();
```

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

| Command | Description |
|---|---|
| `npm run build` | Build all packages |
| `npm run test` | Run tests for `@efficimo/plexus` |
| `npm run lint` | Biome lint across the whole repo |
| `npm run format` | Biome format across the whole repo |
| `npm run typecheck` | TypeScript check across all workspaces |
| `npm run dev` | `docker compose up -d` + `vite dev` for the demo |
