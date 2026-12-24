# @efficimo/plexus

> **Statut : expérimental.** La bibliothèque est en cours d'implémentation : l'API décrite ci-dessous
> n'est pas encore entièrement fonctionnelle et peut changer sans préavis. Ne pas utiliser en production.

Distributed WebRTC mesh network — distance-vector routing between browser tabs and machines. Each node knows only its direct neighbours and what they report; together they know everything.

**Live demo: [efficimo.github.io/plexus](https://efficimo.github.io/plexus/)** — no lobby: invite a
second browser with "Inviter par lien", then send its answer link back (see
[Without a lobby: invite by link](#without-a-lobby-invite-by-link)).

This repository also contains [`@efficimo/constellation`](./packages/constellation), a React component library for visualising a Plexus mesh in real time.

---

## Packages

| Package                                               | Description                                       |
| ----------------------------------------------------- | ------------------------------------------------- |
| [`@efficimo/plexus`](./packages/plexus)               | Core mesh library — WebRTC, routing, lobbies      |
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

The local lobby is a plain Node.js HTTP server that implements the `HttpLobby` REST API. Start it via Docker Compose, then run the demo.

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

Tabs of the same browser share one node: one tab holds it, the others go through that tab.
Use several browsers (or private windows, or `?ns=<name>` for another namespace) to get several
nodes. Add `?maxDirect=2` to the URL to cap direct links: with four nodes, they form a ring and
each one reaches the opposite node through a relay (`relayé`, `via …`).

> The local lobby has no TLS and no credentials: it is meant for local development only.

#### Without a lobby: invite by link or QR code

Add `?lobby=none` (the published demo has no lobby unless `LOBBY_URL` is set). "Inviter
quelqu'un" makes a one-time link carrying a signed offer; whoever opens it and joins gets an answer link
to send back. Opening it in the inviter's browser, in any tab, opens the WebRTC link. The demo
puts the signal in the URL fragment, in base64url (about 600 characters).

Face to face, no link needs to be sent: the invitation is also a QR code, which the other phone reads
with its camera app. It then shows its answer as a QR code, read with "Scanner la réponse" (camera
access requires HTTPS or `localhost`).

To try it in one browser, use the link "Essayer seul" at the bottom of the dialog:
it opens the offer under another namespace, and its answer link comes back to yours. Once linked,
the nodes find the rest of the mesh through route adverts.

---

## Using the library

### What works today

| Feature                                                                                    | Status     |
| ------------------------------------------------------------------------------------------ | ---------- |
| Discovery through one or several lobbies, addressed WebRTC signalling                      | ✅         |
| WebRTC signalling through the mesh (end-to-end encrypted); the lobby is optional           | ✅         |
| First link without a lobby: signed offer and answer carried by the application             | ✅         |
| Direct WebRTC connections, reconnection of a restarted peer                                | ✅         |
| `send` / `broadcast` / `request`, directly or through relays                               | ✅         |
| Multi-hop routing (distance-vector, route adverts signed by the destination)               | ✅         |
| Messages signed by their sender, replay protection, `accept` access control                | ✅         |
| Relays sign their passage; signed list of nodes to avoid, checked on arrival               | ✅         |
| Signed end-to-end acknowledgements, neighbour reputation (black-hole defence)              | ⏳ planned |
| Rate limits per direct neighbour and per sending user, presets, Sybil bucket               | ✅         |
| Announced limits and sending queue: an honest sender is never refused                      | ✅         |
| `slowDown` notice to neighbours over their limit; repeat offenders refused for `banMs`     | ✅         |
| Per-type and per-peer rate overrides, followed by senders                                  | ✅         |
| One node per browser, shared by its tabs (Web Locks election)                              | ✅         |
| Gateway handover when the tab holding the node closes                                      | ✅         |
| Message errors per stream: `subscribe(…).catch(…).finally(…)`                              | ✅         |
| Scoped messaging (mesh, peer, user, channels), typed request/response contracts            | ✅         |
| Cryptographic identity (`nodeId` = public key fingerprint), signed presence and signalling | ✅         |
| Users: `userId` = user key fingerprint, certified nodes, signed public profile             | ✅         |
| End-to-end encryption of addressed messages, even through relays                           | ✅         |
| Adding a device by invite, without the user key leaving its browser                        | ✅         |

### Install

```bash
npm install @efficimo/plexus
# React components (optional)
npm install @efficimo/constellation react
```

### Basic usage

```typescript
import { HttpLobby, Plexus } from "@efficimo/plexus";

// Keys are created on first run and kept in IndexedDB: one user key and one node per browser,
// shared by its tabs. The profile is public and signed by the user key.
const mesh = await Plexus.connect(HttpLobby.create("https://lobby.example"), {
  profile: { name: "Kaito" },
});

// Who is there. Handles are stable: the same node keeps the same object while it is known,
// and the lists only change when someone arrives or leaves.
mesh.peers.subscribe((peers) => console.log(peers.map((peer) => peer.nodeId)));
mesh.users.subscribe((users) => console.log(users.map((user) => user.profile.getValue().name)));

// What arrives
mesh.subscribe(({ from, type, body }) => {
  console.log(from.user.profile.getValue().name, type, body);
});

// Writing: to a peer, to every node of a user, or to the whole mesh
const [peer] = mesh.peers.getValue();
await peer.send("HELLO", { text: "Salut !" }); // encrypted end to end, even through relays
await peer.user.send("HELLO", { text: "On all your devices" });
await mesh.broadcast("SYNC", {}); // readable by the whole mesh

// Request / response: one handler per type; the returned value is the reply,
// a thrown error rejects the caller with PlexusRemoteError
mesh.handle("FETCH_DATA", ({ body }) => ({ data: body }));
const result = await peer.request("FETCH_DATA", { id: 42 });
const fastest = await peer.user.request("FETCH_DATA", { id: 42 }); // all their nodes, first reply wins

// Myself
await mesh.me.user.setProfile({ name: "Kaito", status: "away" });

await mesh.close();
```

A `Peer` exposes `state` (`connecting`, `connected`, `routed`, then `gone` once it left),
`distance` (hops) and its own `messages`; a `User` exposes `profile` and `nodes`. Every
`ReadonlyObservableValue` emits its current value on `subscribe` and has `getValue()`.

### Delivered once

Every message carries a random `msgId`, signed by its sender. A node remembers the `msgId`s it
has handled for the whole replay window (`timing.replayWindowMs`, 5 min, counted from the
message's timestamp): a copy that arrives through another path is ignored, and a message older
than the window is rejected anyway. Both checks hand over to each other with no gap.

Copies of one _logical_ send are different messages — several of my tabs reacting to the same
event, a retry after a timeout. Give them the same `dedupId`:

```typescript
await peer.send("ORDER_PLACED", order, { dedupId: order.id });
await peer.request("CHARGE", payment, { dedupId: payment.id });
```

Each recipient delivers a `dedupId` once per sender user and message type during the window
(further copies show up on `diagnostics.dropped` with the reason `duplicate`). A copied request
does not call the handler again: it gets the first one's reply, even if it arrives while the
handler is still running.

### Typed channels

A channel is declared once, as a contract shared by both sides: its name (the message type on the
wire) and, for each kind of exchange, an optional schema — any
[Standard Schema](https://standardschema.dev) works (Zod, Valibot, ArkType…). On the wire, nothing
changes.

```typescript
import { defineChannel } from "@efficimo/plexus";
import * as z from "zod/mini";

export const Chat = defineChannel("chat", { message: z.object({ text: z.string() }) });
export const Search = defineChannel("search", {
  request: z.object({ q: z.string() }), // the body of a request
  response: z.array(z.string()), // its response
});
// Typing only, no validation at runtime: <Message, Request, Response>
export const Cursor = defineChannel<{ x: number; y: number }>("cursor");

const chat = mesh.channel(Chat);
chat.subscribe(({ from, body }) => console.log(body.text)); // invalid bodies: see below
await chat.broadcast({ text: "Hello" });
await chat.send(peer, { text: "Hi" });

const search = mesh.channel(Search, { timeout: 2_000 }); // default send options
search.handle(({ body }) => index.find(body.q)); // must return string[]
const hits = await search.request(peer, { q: "plexus" }); // string[], validated
```

A kind of exchange without a schema (or `never` in the generics) is closed: `Chat` has no
`request` and `Search` no `send`, and the compiler says so. What arrives is always validated: a
message before `subscribe`, a request before `handle` (refused: the caller gets `INVALID`), a
response twice — when the handler returns it, to catch your own bug, and when it reaches the
caller, who must not trust the peer (`PlexusValidationError`). What leaves is only typed. Rejected
bodies are also reported on `mesh.diagnostics.errors`, with the context `channel chat`.

#### With one peer, or one user

A peer or a user is a scope too: what it fixes disappears from the calls and from what is
received. There is no `broadcast` where the recipient is fixed.

```typescript
peer.subscribe(({ type, body }) => …); // only what this node sends me, no `from`
const withBob = peer.channel(Chat);
await withBob.send({ text: "Hi" });
withBob.subscribe(({ body }) => …); // neither `from` nor `type`
const mine = await peer.channel(Search).request({ q: "plexus" }); // validated

const bob = peer.user;
bob.subscribe(({ from, type, body }) => …); // any of their nodes, also those joining later
await bob.channel(Chat).send({ text: "On all your devices" });
bob.channel(Chat).subscribe(({ from, body }) => …); // `from`: which of their nodes
```

| Scope             | `send` / `request` | `subscribe` and `handle` receive |
| ----------------- | ------------------ | -------------------------------- |
| `mesh`            | `(to, type, body)` | `{ from, type, body }`           |
| `peer`            | `(type, body)`     | `{ type, body }`                 |
| `user`            | `(type, body)`     | `{ from, type, body }`           |
| `mesh.channel(C)` | `(to, body)`       | `{ from, body }`                 |
| `peer.channel(C)` | `(body)`           | `{ body }`                       |
| `user.channel(C)` | `(body)`           | `{ from, body }`                 |

Every received message also has `route`.

A request is answered by the most precise handler of its type: the one of the node that sent it
(`peer.handle`, `peer.channel(C).handle`), then the one of its user (`user.handle`,
`user.channel(C).handle`), then the one for everyone (`mesh.handle`, `mesh.channel(C).handle`);
with none, the caller gets `NO_HANDLER`. One handler per type and per scope. `exclusive` and
`rate` stay options of the type, on `mesh.handle` only.

```typescript
mesh.handle("quota", () => 10);
bob.handle("quota", () => 100); // all of bob's nodes, also those joining later
peer.handle("quota", () => 0); // this node only, even if it leaves and comes back
```

### Message errors: `subscribe(…).catch(…).finally(…)`

Every `subscribe` — on `mesh`, a channel or a peer — and every `handle`
returns the same chainable subscription. `.catch` receives what happened to a message besides its
normal delivery, as a `MessageError` discriminated by `kind`; `.finally` runs once, when the
subscription stops (`unsubscribe()`, `mesh.close()`, or the peer leaving the mesh).

```typescript
chat
  .subscribe(({ from, body }) => console.log(body.text)) // valid bodies only, typed
  .catch((error) => {
    switch (error.kind) {
      case "invalid": // body refused by the schema; sender verified
        error.message.from.send("chat:error", { issues: error.issues.map((i) => i.message) });
        break;
      case "crossed": // went through nodes to avoid, delivered anyway
        console.warn(error.message.route.crossed);
        break;
      case "dropped": // dropped on arrival (duplicate, bad signature…): nothing verified
        console.warn(error.reason, "claimed by", error.claimedFrom);
        break;
    }
  })
  .finally(() => console.log("no more chat"));

chat.handle(({ body }) => body.text.toUpperCase()).catch((error) => console.error(error)); // "invalid", "handler" (the handler threw), "crossed"
```

| `kind`    | When                                                 | Seen by                                |
| --------- | ---------------------------------------------------- | -------------------------------------- |
| `invalid` | body refused by the channel schema                   | `channel.subscribe`, `channel.handle`  |
| `handler` | a request handler threw, or its response was refused | `handle`, `channel.handle`             |
| `crossed` | the message crossed nodes its sender asked to avoid  | every stream that delivers the message |
| `dropped` | dropped on arrival; `claimedFrom` is not verified    | `mesh.subscribe`, `channel.subscribe`  |

A stream goes on after an error: `.catch` is called once per failed message. There is no `.then`,
so `await` does not mistake a subscription for a promise. Without `.catch`, nothing changes: errors
still go to `mesh.diagnostics` only. `subscribe({ next, error, complete })` does the same.

### Options

```typescript
const mesh = await Plexus.connect(
  MultiLobby.create([HttpLobby.create(primary), HttpLobby.create(backup)]),
  {
    profile: { name: "Kaito" },
    identity: {
      namespace: "my-app", // IndexedDB names: my-app-user, my-app-node
      passphrase, // encrypted fallback when IndexedDB cannot hold keys
      // store: "memory", user, node: keys already loaded by the application
    },
    restore: { backup, passphrase }, // restore the user key from `me.user.exportBackup`
    accept: ({ userId }) => team.has(userId), // who may open a direct link
    avoid: [suspiciousNodeId], // default for every send
    transport: { iceServers }, // or a PeerTransport
    limits: { maxDirect: 8, maxHops: 16 },
    tabs: "gateway", // or "independent": one node per tab
    meshSignaling: true, // propose direct links through the mesh (default)
    timing: { requestTimeoutMs: 10_000 },
  },
);
mesh.storage; // where the keys live: { user: "indexeddb" | "encrypted" | "memory" | "provided", node: … }
```

Lobby rhythm belongs to the lobby: `HttpLobby.create(url, { headers, announceIntervalMs,
discoveryIntervalMs, signalPollIntervalMs })`. `MultiLobby` removes the single point of failure:
an operation only fails when every lobby fails, partial failures go to `diagnostics.errors`.

#### Signalling through the mesh, and no lobby at all

Once linked, a node proposes direct links to the nodes it already reaches through relays, without
the lobby: offer, answer and refusal travel as addressed messages (`plexus:signal`), encrypted end
to end, so relays never see the ICE candidates. The same rules apply as through the lobby — the
smaller `nodeId` proposes, `accept` on both sides — and route adverts carry the free slots of their
node, so a full node is left alone. A node with a single direct neighbour proposes links at once,
not to depend on it. `meshSignaling: false` turns this off.

The lobby is then optional: `Plexus.connect(options)` starts a node alone, until a first link is
opened by the application. Without a lobby, a node that restarts on its own needs a new first link
to come back.

#### A first link carried by the application

Plexus hands out an offer as compact bytes (`Uint8Array`); how they travel (URL, QR code, NFC tag,
chat message) is up to the application. The answer travels back the same way, and `acceptSignal`
takes both:

```ts
// Alice
const offer = await mesh.createOffer({ ttlMs: 10 * 60_000 }); // 10 min by default, 1 h at most
share(offer.signal); // the application's job
const bob = await offer.peer; // once Bob's answer has been accepted

// Bob
const info = await inspectSignal(signal); // optional: who invites, before accepting anything
const received = await mesh.acceptSignal(signal); // validated and verified by Plexus
if (received.kind === "answer") {
  received.from; // who invites: nodeId, userId, signed profile
  share(received.signal);
}

// Alice, when the answer comes back
await mesh.acceptSignal(answer); // { kind: "connected", peer }
```

Two formats, chosen per offer:

| `format`             | Size              | Who invites                                       | For                              |
| -------------------- | ----------------- | ------------------------------------------------- | -------------------------------- |
| `"signed"` (default) | 420 to 450 bytes  | known and verified before answering               | links, QR codes, chat            |
| `"minimal"`          | at most 100 bytes | verified on the link itself, before anything else | small NFC tags, sound, in person |

```ts
const offer = await mesh.createOffer({ format: "minimal", label: "Zoé" }); // label: 20 bytes at most
await mesh.acceptSignal(signal, { allowMinimal: true }); // refused without this option
```

A minimal offer has no `from`: `label` is an unproven hint ("Connect with Zoé?"), and `acceptPeer`
runs once the link is open and the peer identified, before any message is routed. Use it when the
channel itself is trusted, typically face to face. With a full `label`, there may be no room left
for a public address: such an offer only works on the same local network.

An offer has no recipient: the first valid answer uses it up, before `expiresAt`. `acceptPeer`
applies on both sides; a tampered or expired signal is rejected. At most 8 offers wait for an
answer at a time, and a waiting offer takes no direct slot; `offer.cancel()` drops it. Once linked,
the node finds the rest of the mesh through route adverts, and links to it through the mesh. In a
satellite tab the offer lives in the gateway: it is lost if that tab closes. Design:
[docs/link-join.md](docs/link-join.md).

### Diagnostics

`mesh.diagnostics` gathers what helps understanding but is not needed to run the application:
`errors` (`{ context, error }`), `dropped` (messages discarded, with their reason), `routeViolations`
(messages that crossed a node their sender wanted to avoid) and `capacity` (free direct slots).

### Routing and access control

Each node opens at most `limits.maxDirect` direct links and reaches the others through relays.
`peer.state` is `"connected"` for direct peers, `"routed"` for the others, with their `distance`.

- Every node periodically signs a **route advert** (`timing.routeAdvertIntervalMs`, 10 s)
  carrying an increasing sequence number. Relays propagate it but cannot forge a destination or a
  fresher route; a route not refreshed for three intervals expires.
- Every message is **signed by its original sender**; relays can neither alter it nor speak for
  someone else. A message already seen, or whose timestamp is outside `timing.replayWindowMs`
  (5 min), is rejected and reported on `diagnostics.dropped`.
- Every message addressed to a node (`send`, `request` and its response) is **encrypted end to
  end** for that node's key (ephemeral ECDH, HKDF, AES-GCM): relays only see the header — sender,
  recipient, type, timestamps. Nothing to configure: the node key that signs also decrypts.
  A `broadcast` has no single recipient and stays readable by the whole mesh.
- `accept` decides who may open a direct link with the node — the hook for an allow-list. The
  candidate carries its verified `userId`, so the list can name users rather than devices.

#### Rate limits

Every node bounds what it accepts, per direct neighbour and per sending user, so that a node that
joins the mesh cannot drown it. Active by default with the `balanced` preset:

```typescript
await Plexus.connect(lobby, { limits: { rate: "strict" } }); // "balanced", "strict", "trusted", "realtime"
await Plexus.connect(lobby, {
  limits: { rate: { preset: "trusted", perOrigin: { broadcasts: 50 } } },
});
await Plexus.connect(lobby, { limits: { rate: false } }); // no limit at all
```

- **Per link**, checked before decoding or verifying anything: frames and bytes per second from
  each direct neighbour, relayed traffic included. Excess frames are dropped and reported on
  `diagnostics.errors` (`rate limit <nodeId>`, once per second at most), and the neighbour is told
  to pause (`slowDown`). A neighbour over its link limit three seconds within a minute has its link
  closed and is refused as a direct peer for `banMs` (10 minutes, 1 hour with `strict`).
- **Per user** (`userId`: all nodes of a user share it), checked once the signature is verified,
  at every relay as well as on arrival: messages addressed to this node, `broadcast` (counted at
  every hop, so a flood stops at the first one), relayed traffic (`relayFactor` × the limit), and
  requests in progress.
- **Strangers** — users none of whose nodes has been a direct peer for `strangerMs` — also share
  one common bucket: a thousand fake identities get one small budget between them. That trust
  (`trusted` in `plexus.users`) is kept in the seen book and given back to the node on restart.
- Over the limit, a message is dropped with the reason `rateLimited` (`diagnostics.dropped`, and
  `.catch` with `kind: "dropped"`); a request fails for the caller with
  `{ error: "RATE_LIMITED", retryAfter }`, as long as answering does not amplify a flood.

Each node also **announces** its limits: per user in its signed route advert (a relay cannot
change them), per link in a `limits` frame when the link opens. `send`, `broadcast` and `request`
then wait in a **sending queue** until the limits of the destination and of the next hop let them
go, slightly under what was announced, instead of being refused there. The queue is bounded
(`queue.maxPending`, `queue.maxWaitMs`); beyond it, the call fails locally:

```typescript
try {
  await peer.send("CURSOR", position);
} catch (error) {
  if (error instanceof PlexusRateLimitError) slowDown(error.retryAfter);
}
```

A message type can have its own limit, in the configuration or where it is handled (the latter
wins). It replaces the per-user limit for messages and requests addressed to this node, is
announced in the signed route advert (unless `announce: false`, at most 32 types), and senders
pace themselves on it:

```typescript
await Plexus.connect(lobby, {
  limits: { rate: { types: { search: { messages: 2, burst: 5 } } } },
});
mesh.handle("upload", onUpload, { rate: { messages: 1, burst: 2 } });
mesh.handle("audit", onAudit, { rate: { messages: 1, announce: false } }); // not announced
```

Between the tabs of a browser, the limit of the oldest tab handling the type applies.

`rate.for` overrides the limits for one peer: it receives `{ userId, nodeId, direct }` and returns
a preset, a configuration (`perLink`, `perOrigin`, `types`), or nothing to keep the global base.
It is called once per user and once per direct link, then kept. An overridden user is never a
stranger. When the application's list changes, `mesh.refreshRates(userId)` (or
`mesh.refreshRates()` for everybody) calls it again, and direct neighbours receive their new
limits at once.

```typescript
await Plexus.connect(lobby, {
  limits: {
    rate: {
      preset: "strict",
      for: ({ userId, nodeId, direct }) => {
        if (team.has(userId)) return "trusted";
        if (direct && relays.has(nodeId)) return { perLink: { messages: 2_000 } };
        return undefined;
      },
    },
  },
});
```

The route advert stays the same for everybody, so the mesh does not learn who is favoured. A
direct neighbour learns its own limits from the `limits` frame of its link; a distant sender whose
queue starts waiting asks the destination (`plexus:limits`, answered end-to-end encrypted, kept
5 minutes). Details in [`docs/rate-limit.md`](docs/rate-limit.md).

#### Nodes to avoid, accountable relays

Every relay signs its passage: "I received this message from that peer". Attestations are chained,
and the last one must name the direct peer that hands the message over, so a relay cannot hide
from the path. The receiver gets the verified path, and the sender can list nodes it does not want
its message to cross:

```typescript
await peer.send("SECRET", body, { avoid: [suspiciousNodeId] }); // also request / broadcast

mesh.subscribe(({ route }) => {
  route.path; // relays crossed, in order (verified)
  route.avoid; // nodes the sender wanted to avoid (signed: relays cannot remove the list)
  route.crossed; // the ones crossed anyway
});
mesh.diagnostics.routeViolations.subscribe(({ route }) => console.warn(route.crossed));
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

`Plexus.connect` handles both keys: one user key and one node per browser, shared by its tabs
(see [Tabs](#tabs-one-node-per-browser)). My other devices are other nodes of the same user,
grouped in `mesh.users`: `mesh.me.user.nodes` lists them.

`mesh.users` holds only users reachable now. `mesh.seen` also remembers those who left: online
ones first, then from the most recently seen, each with `online`, `lastSeen` and their latest
profile. It keeps 500 users for 30 days (`connect({ seen: { maxUsers, ttlMs } })`), forgets those
never met as a direct peer first, and `mesh.forget(userId?)` erases one user or all of them;
`seen: false` keeps online users only. The book survives a reload: it is stored in IndexedDB
(`<namespace>-seen`, written by the tab holding the node) and every profile is verified again
when read; with `identity.store: "memory"` it stays in memory. See [docs/seen.md](docs/seen.md).

```typescript
mesh.seen.subscribe((users) => {
  for (const { profile, online, lastSeen } of users) {
    console.log(profile.name, online ? "online" : `seen ${new Date(lastSeen).toLocaleString()}`);
  }
});
```

The user key is the one to back up; a node key can be re-created, then certified again. A
certificate cannot be revoked yet: a lost device stays certified until the user key is replaced.

#### Adding a device

The user key never leaves the browser that created it: on a phone, `connect` would create
another one — another person. An already connected device invites the phone instead:

```typescript
// On the laptop
const invite = await mesh.me.user.inviteDevice({
  confirm: ({ code }) => window.confirm(`Code ${code}: accept this device?`), // optional
});
showQrCode(`https://app.example/join?invite=${invite.token}`); // single use, 10 min by default

// On the phone
const mesh = await Plexus.connect(lobby, {
  invite: token,
  onInviteCode: (code) => show(code), // the same code as on the laptop
});
mesh.me.user.userId; // the laptop's user
mesh.me.user.holdsKey; // false: the user key did not travel
```

The phone joins the mesh with a provisional identity, proves it knows the invite's secret (in a
request encrypted for the inviting node), and receives a certificate for its own node, plus a
_device delegation_: the user key vouches for a key of the phone's browser. Its other tabs use
that delegation to get their own certificate, with no new invite. The phone itself holds no user
key, so `setProfile` and `inviteDevice` ask a device that does (`exportBackup` fails), and fail if
none is reachable. A browser that already holds a user key refuses an invite.

While enrolling, the new node is its own provisional user: an `accept` allow-list on the
inviting side must let it through.

#### Keys and storage

Each key is one P-256 key pair, used both to sign (ECDSA) and to agree on shared secrets (ECDH).
A node's `nodeId` (or a user's `userId`) is the SHA-256 fingerprint of the public key, so it cannot
be claimed without the private key. Presence entries and WebRTC signalling messages are signed;
signalling signatures cover the SDP, hence the DTLS fingerprint, so a malicious lobby cannot sit
between two nodes.

Private keys are imported **non-extractable**: scripts can use them, never read them.

| Store                    | Where                                                                  | Survives "clear site data" | Notes                                             |
| ------------------------ | ---------------------------------------------------------------------- | -------------------------- | ------------------------------------------------- |
| `IndexedDbIdentityStore` | IndexedDB, keys kept as `CryptoKey`                                    | No                         | Default in browsers; asks for persistent storage  |
| `EncryptedIdentityStore` | `localStorage` (or any key-value storage), encrypted with a passphrase | No                         | Fallback where IndexedDB cannot hold `CryptoKey`s |
| `MemoryIdentityStore`    | Memory                                                                 | No                         | Tests, last resort                                |

`Plexus.connect` really tests IndexedDB and falls back to the encrypted store (if
`identity.passphrase` is given), then to memory; `mesh.storage` tells which one was used. Nothing
is Chromium-specific.

Nothing stored by the origin survives a manual clear: to keep the user identity, or move it to
another device, save a passphrase-encrypted backup outside the browser. The user key created by
`Plexus.connect` is exportable for that purpose:

```typescript
const backup = await mesh.me.user.exportBackup("passphrase"); // JSON: PBKDF2 + AES-GCM
// ... download it, then on the other device:
const mesh = await Plexus.connect(lobby, { restore: { backup, passphrase: "passphrase" } });
```

### Tabs: one node per browser

A browser is a single node, whatever the number of open tabs: one node key, one `nodeId`, one set
of WebRTC links. The first tab takes a Web Lock and holds the node (`mesh.me.role` is
`"gateway"`); the others (`"satellite"`) go through it over a `BroadcastChannel`. Every tab gets
the same API: `peers`, `users`, `subscribe`, `send`, `request`, `handle`…

- A message received by the node reaches every tab; each one delivers it to its own subscribers.
- A response goes back to the tab that sent the request.
- A request goes to the oldest tab with the most precise handler (node, then user, then
  everyone): one tab can answer bob while another answers everyone. With none, the caller gets
  `NO_HANDLER` at once.

Tabs are not addressable from the mesh: channel names do that. A well-known name (`chat`) is a
channel of the whole node; a unique name, opened by one tab and passed to the peer in a first
request, reaches that tab only — and fails with `NO_HANDLER` once it is closed:

```typescript
const session = mesh.channel(defineChannel(`edit:${crypto.randomUUID()}`, { request: EditSchema }));
session.handle(({ body, from }) => applyEdit(from, body), { exclusive: true });
```

`exclusive: true` makes `handle` throw when another tab of the browser already handles the type.
A request in flight to a tab that closes fails with `{ error: "TAB_CLOSED" }`. `mesh.plexus`
exists only in the tab that holds the node; `mesh.port` works everywhere.

`tabs: "independent"` gives each tab its own node instead (the default without Web Locks or
`BroadcastChannel`, or when the application passes `identity.node` or `store: "memory"`).

When the tab holding the node closes or crashes, the oldest remaining tab takes it over: same key,
same `nodeId`, so peers see the node come back. `me.role` switches to `"gateway"`; handlers,
channels and pending invitations follow their tab; handles (`Peer`, `User`, `Me`) stay the same
objects. An operation in flight at that moment fails with `PlexusStateError` (never replayed);
one started during the takeover waits for it. A tab that cannot read the user key (`store:
"memory"`, key given to the first tab only) refuses to take over and reports it in
`diagnostics.errors`.

### Custom lobby

The lobby only bootstraps the mesh: presence of the nodes, and a mailbox for WebRTC signalling.
`HttpLobby`, `MemoryLobby` and `MultiLobby` are provided; any object implementing `Lobby` works:

```typescript
import type { Lobby, PresenceEntry, SignalMessage } from "@efficimo/plexus";

const myLobby: Lobby = {
  async announce(entry: PresenceEntry) {
    /* publish or refresh; expire stale entries */
  },
  async withdraw(nodeId: string) {
    /* ... */
  },
  async list(): Promise<PresenceEntry[]> {
    return [];
  },
  async signal(message: SignalMessage) {
    /* store in the inbox of message.to */
  },
  async drainSignals(nodeId: string): Promise<SignalMessage[]> {
    return []; /* read AND delete */
  },
  intervals: { discoveryIntervalMs: 5_000 }, // optional
};
```

Nodes do not trust the lobby: every presence entry and signal is checked against its schema
(`PresenceEntrySchema`, `SignalMessageSchema`) and its signature. The wire-format schemas
([Zod Mini](https://zod.dev/packages/mini)) are exported, along with the types inferred from them.

### React visualisation

```tsx
import {
  ConstellationGraph,
  MessageLog,
  UserList,
  useCapacity,
  usePeers,
} from "@efficimo/constellation";

function App({ mesh }) {
  return (
    <>
      <ConstellationGraph mesh={mesh} />
      <UserList mesh={mesh} />
      <MessageLog mesh={mesh} maxEntries={100} />
    </>
  );
}

function MeshStatus({ mesh }) {
  const peers = usePeers(mesh);
  const { freeSlots } = useCapacity(mesh);
  return (
    <p>
      {peers.length} pairs — {freeSlots} slots libres
    </p>
  );
}
```

### Advanced: the `Plexus` node

`Plexus.connect` is a façade over a `Plexus` node, reachable as `mesh.plexus` for everything it
does not cover (`mesh.port` gives the subset the façade itself uses, `MeshPort`). A node can also be built by hand — keys loaded by the application, its own
stores, raw streams (`nodes`, `users`, `onPeerConnected`, `onMessageReceived`, `onRequest`…):

```typescript
import { createPlexusUser, Mesh, Plexus, signProfile } from "@efficimo/plexus";

const node = new Plexus({
  identity: nodeIdentity,
  // The user certifies this node and signs their public profile
  user: await createPlexusUser(userIdentity, nodeIdentity, { name: "Kaito" }),
  lobby,
});
node.onMessageReceived.subscribe(({ stamps, body, user }) =>
  console.log(user?.metadata.name, body),
);
await node.join();
await node.send({ to: nodeId, type: "HELLO", body: {} });
await node.updateProfile(await signProfile(userIdentity, { name: "Kaito", status: "away" }));

// Or wrap it to get the handles anyway
const mesh = new Mesh(node, { userIdentity });
```

No need for several devices? Use the same identity for both:
`createPlexusUser(identity, identity, metadata)` (then `userId === nodeId`).

### Testing without network

`MemoryLobby` and `MemoryTransport` run a whole mesh in memory:

```typescript
import {
  MemoryLobby,
  MemoryNetwork,
  MemoryTransport,
  Plexus,
  PlexusIdentity,
} from "@efficimo/plexus";

const lobby = MemoryLobby.create({ discoveryIntervalMs: 50, signalPollIntervalMs: 20 });
const network = new MemoryNetwork();
const connect = async (name: string) => {
  const node = await PlexusIdentity.generate();
  return Plexus.connect(lobby, {
    profile: { name },
    identity: { store: "memory", node },
    transport: new MemoryTransport(network, node.nodeId),
  });
};

const a = await connect("a");
const b = await connect("b");
```

Several tabs of one browser: pass the same `MemoryTabs` as `tabs` to each `connect`.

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

Both packages are released together, at the same version, from GitHub Actions by pushing a tag
`v<version>`: no npm token, with
[provenance](https://docs.npmjs.com/generating-provenance-statements). The `package.json` files
stay at `0.0.0`; the workflow takes the version from the tag, lints, type-checks, tests and
builds, then publishes `@efficimo/plexus` and, only if that succeeded, `@efficimo/constellation`.

```bash
git tag -s v0.1.0 -m "v0.1.0" && git push origin v0.1.0
```

Each package must have this repository's `publish.yml` workflow declared as its **Trusted
Publisher** on npmjs.com (package settings → Trusted publishing).

Right after a release, the registry may list the new version a few minutes before it serves its
tarball: wait for it before depending on that version elsewhere.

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
