import { ConstellationGraph, MessageLog } from "@efficimo/constellation";
import { Plexus } from "@efficimo/plexus";
import { useState } from "react";
import { createLocalBeacon, getOrCreateIdentity } from "./config.js";

export default function App() {
  const [node, setNode] = useState<Plexus | null>(null);
  const [error, setError] = useState<string | null>(null);

  const join = async () => {
    setError(null);
    try {
      const n = new Plexus({ identity: getOrCreateIdentity(), beacon: createLocalBeacon() });
      await n.join();
      setNode(n);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  if (node) {
    return (
      <main>
        <ConstellationGraph node={node} />
        <MessageLog node={node} />
      </main>
    );
  }

  return (
    <main>
      <h1>Plexus Demo (local)</h1>
      <p>
        Le lobby tourne sur <code>localhost:3000</code> via Docker.
      </p>
      {error && <p role="alert">{error}</p>}
      <button type="button" onClick={join}>
        Rejoindre la constellation
      </button>
    </main>
  );
}
