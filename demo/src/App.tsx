import { ConstellationGraph, MessageLog } from "@efficimo/constellation";
import {
  exportIdentityBackup,
  type IdentityStoreMode,
  importIdentityBackup,
  loadOrCreateIdentity,
  Plexus,
} from "@efficimo/plexus";
import { type ChangeEvent, useEffect, useState } from "react";
import {
  createLocalBeacon,
  detectTabIdentityStore,
  downloadJson,
  maxDirectFromUrl,
  userIdFor,
} from "./config.js";

const MODE_LABELS: Record<IdentityStoreMode, string> = {
  indexeddb: "IndexedDB",
  encrypted: "stockage chiffré par phrase de passe",
  memory: "mémoire seulement — identité perdue à la fermeture",
};

export default function App() {
  const [node, setNode] = useState<Plexus | null>(null);
  const [mode, setMode] = useState<IdentityStoreMode | null>(null);
  const [passphrase, setPassphrase] = useState("");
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

  const run = async (action: () => Promise<void>) => {
    setError(null);
    try {
      await action();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const joinWith = async (importFile?: File) => {
    const detected = await detectTabIdentityStore(passphrase || undefined);
    if (importFile) {
      if (!passphrase) throw new Error("Saisis la phrase de passe de la sauvegarde");
      const backup = JSON.parse(await importFile.text());
      await detected.store.save(
        await importIdentityBackup(backup, passphrase, { exportable: true }),
      );
    }
    const identity = await loadOrCreateIdentity(detected.store, { exportable: true });
    const n = new Plexus({
      identity,
      userId: userIdFor(identity.nodeId),
      beacon: createLocalBeacon(),
      maxDirect: maxDirectFromUrl(),
    });
    await n.join();
    setMode(detected.mode);
    setNode(n);
  };

  const onImport = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) void run(() => joinWith(file));
  };

  const exportIdentity = () =>
    run(async () => {
      if (!node) return;
      if (!passphrase) throw new Error("Saisis une phrase de passe pour chiffrer la sauvegarde");
      const backup = await exportIdentityBackup(node.identity, passphrase);
      downloadJson(`plexus-identity-${node.nodeId.slice(0, 8)}.json`, backup);
      setStatus("Sauvegarde téléchargée");
    });

  const ping = () =>
    run(async () => {
      if (!node) return;
      const reached = await node.broadcast({ type: "PING", body: { at: Date.now() } });
      setStatus(
        `PING diffusé par ${reached} pair${reached > 1 ? "s" : ""} direct${reached > 1 ? "s" : ""}`,
      );
    });

  const leave = async () => {
    await node?.leave();
    setNode(null);
    setStatus(null);
  };

  const passphraseField = (
    <label>
      Phrase de passe{" "}
      <input
        type="password"
        autoComplete="off"
        value={passphrase}
        onChange={(event) => setPassphrase(event.target.value)}
      />
    </label>
  );

  if (node) {
    return (
      <main>
        <h1>Plexus Demo (local)</h1>
        <p>
          Identité <code>{node.nodeId}</code> — stockage : {mode && MODE_LABELS[mode]} —{" "}
          {node.identity.exportable ? "exportable" : "non exportable"}
        </p>
        <p>
          <button type="button" onClick={ping}>
            Ping tout le monde
          </button>{" "}
          <button type="button" onClick={leave}>
            Quitter
          </button>{" "}
          {status && <output>{status}</output>}
        </p>
        <p>
          {passphraseField}{" "}
          <button type="button" onClick={exportIdentity}>
            Exporter l'identité
          </button>
        </p>
        {error && <p role="alert">{error}</p>}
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
      <p>
        {passphraseField}
        <br />
        <small>
          Sert au repli chiffré si IndexedDB est indisponible, et à l'import d'une sauvegarde.
        </small>
      </p>
      {error && <p role="alert">{error}</p>}
      <p>
        <button type="button" onClick={() => run(() => joinWith())}>
          Rejoindre la constellation
        </button>{" "}
        <label>
          Importer une identité <input type="file" accept="application/json" onChange={onImport} />
        </label>
      </p>
    </main>
  );
}
