import { useState } from "react";
import { Plexus } from "@efficimo/plexus";
import { ConstellationGraph, MessageLog } from "@efficimo/constellation";
import {
  isGistMode,
  createLocalBeacon,
  createGistBeacon,
  getOrCreateIdentity,
} from "./config.js";

type GistForm = { token: string; lobbyGistId: string; passphrase: string };

export default function App() {
  const [node, setNode] = useState<Plexus | null>(null);
  const [form, setForm] = useState<Partial<GistForm>>({});
  const [error, setError] = useState<string | null>(null);

  const join = async (beacon: ReturnType<typeof createLocalBeacon>) => {
    setError(null);
    try {
      const n = new Plexus({ identity: getOrCreateIdentity(), beacon });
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

  if (isGistMode) {
    return (
      <main>
        <h1>Plexus Demo</h1>
        <p>Entrez vos identifiants GitHub pour rejoindre la constellation.</p>
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            const { token, lobbyGistId, passphrase } = form as GistForm;
            await join(createGistBeacon(token, lobbyGistId, passphrase));
          }}
        >
          <label>
            GitHub PAT (scope&nbsp;: gist)
            <input
              type="password"
              required
              autoComplete="off"
              onChange={(e) => setForm((p) => ({ ...p, token: e.target.value }))}
            />
          </label>
          <label>
            Lobby Gist ID
            <input
              required
              onChange={(e) => setForm((p) => ({ ...p, lobbyGistId: e.target.value }))}
            />
          </label>
          <label>
            Passphrase partagée
            <input
              type="password"
              required
              autoComplete="off"
              onChange={(e) => setForm((p) => ({ ...p, passphrase: e.target.value }))}
            />
          </label>
          {error && <p role="alert">{error}</p>}
          <button type="submit">Rejoindre la constellation</button>
        </form>
      </main>
    );
  }

  return (
    <main>
      <h1>Plexus Demo (local)</h1>
      <p>Le lobby tourne sur <code>localhost:3000</code> via Docker.</p>
      {error && <p role="alert">{error}</p>}
      <button onClick={() => join(createLocalBeacon())}>
        Rejoindre la constellation
      </button>
    </main>
  );
}
