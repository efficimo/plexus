import { ConstellationGraph, MessageLog } from "@efficimo/constellation";
import { Plexus } from "@efficimo/plexus";
import { useEffect, useState } from "react";
import { createLocalBeacon, getOrCreateIdentity } from "./config.js";

export default function App() {
  const [node, setNode] = useState<Plexus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  useEffect(() => {
    if (!node) return;
    // Retrait propre du lobby à la fermeture de l'onglet (au mieux : le lobby expire sinon).
    const onPageHide = () => void node.leave();
    window.addEventListener("pagehide", onPageHide);
    const errors = node.onError.subscribe(({ context, error }) =>
      console.warn(`[plexus] ${context}`, error),
    );
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      errors.unsubscribe();
    };
  }, [node]);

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

  const leave = async () => {
    await node?.leave();
    setNode(null);
    setStatus(null);
  };

  const ping = async () => {
    if (!node) return;
    const reached = await node.broadcast({ type: "PING", body: { at: Date.now() } });
    setStatus(`PING envoyé à ${reached} pair${reached > 1 ? "s" : ""}`);
  };

  if (node) {
    return (
      <main>
        <h1>Plexus Demo (local)</h1>
        <p>
          <button type="button" onClick={ping}>
            Ping tout le monde
          </button>{" "}
          <button type="button" onClick={leave}>
            Quitter
          </button>{" "}
          {status && <output>{status}</output>}
        </p>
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
