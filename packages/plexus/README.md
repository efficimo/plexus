# @efficimo/plexus

> **Status: experimental.** The API may change without notice before 1.0. Do not use in
> production yet.

Distributed WebRTC mesh network for the browser: distance-vector routing between tabs and
machines. Each node knows only its direct neighbours and what they report; together they know
everything.

- Discovery through one or several lobbies, WebRTC links, multi-hop routing.
- `send`, `broadcast` and `request`, directly or through relays.
- Cryptographic identity: a node is the fingerprint of its key, a user is the fingerprint of
  theirs, and every message, route and profile is signed.
- Addressed messages are encrypted end to end, even through relays.
- One node per browser, shared by its tabs.
- Rate limits per neighbour and per sending user, announced so that honest senders are never
  refused.

## Install

```bash
npm install @efficimo/plexus
```

ESM only, with types. Runs in the browser; Node needs a WebRTC implementation for real links.

## Usage

```typescript
import { HttpLobby, Plexus } from "@efficimo/plexus";

// Keys are created on first run and kept in IndexedDB. The profile is public and signed.
const mesh = await Plexus.connect(HttpLobby.create("https://lobby.example"), {
  profile: { name: "Kaito" },
});

mesh.peers.subscribe((peers) => console.log(peers.map((peer) => peer.nodeId)));
mesh.messages.subscribe(({ from, type, body }) => {
  console.log(from.user.profile.getValue().name, type, body);
});

const [peer] = mesh.peers.getValue();
await peer.send("HELLO", { text: "Hi!" }); // encrypted end to end
await mesh.broadcast("SYNC", {}); // readable by the whole mesh

mesh.handle("FETCH_DATA", ({ body }) => ({ data: body }));
const result = await peer.request("FETCH_DATA", { id: 42 });

await mesh.close();
```

## Documentation

The full guide — typed channels, message errors, routing and access control, identity and
devices, tabs, rate limits, custom lobbies, testing without network — is in the
[repository README](https://github.com/efficimo/plexus#readme).

React components to visualise a mesh: [`@efficimo/constellation`](https://www.npmjs.com/package/@efficimo/constellation).

## License

MIT
