# @efficimo/constellation

> **Status: experimental.** The API may change without notice before 1.0.

React components and hooks to follow a [Plexus](https://www.npmjs.com/package/@efficimo/plexus)
mesh in real time: the nodes it knows, how each one is reached, and the messages, requests and
responses going through.

## Install

```bash
npm install @efficimo/constellation @efficimo/plexus react
```

`@efficimo/plexus` (0.1 or later) and `react` (18 or later) are peer dependencies. ESM only,
with types.

## Usage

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
      {peers.length} peers — {freeSlots} free slots
    </p>
  );
}
```

`mesh` is what `Plexus.connect` returns.

| Export                                | Role                                                                       |
| ------------------------------------- | -------------------------------------------------------------------------- |
| `ConstellationGraph`                  | every known node as a card, with the relay it is reached through           |
| `NodeCard`, `displayName`             | one node: its user's name, state (connecting, connected, relayed) and hops |
| `MessageLog`                          | the latest messages, requests and responses: kind, type and sender         |
| `UserList`, `seenAgo`                 | the users seen (`mesh.seen`): online, or seen some time ago                |
| `usePeers`, `useUsers`, `useCapacity` | the mesh's peers, users and free slots, as React state                     |
| `useSeen`                             | the users seen, online or not, as React state                              |
| `useObservableValue`                  | any Plexus observable value, as React state                                |

## Documentation

See the [repository README](https://github.com/efficimo/plexus#readme).

## License

MIT
