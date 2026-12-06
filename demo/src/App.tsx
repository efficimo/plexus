import {
  ConstellationGraph,
  MessageLog,
  UserList,
  useObservableValue,
} from "@efficimo/constellation";
import { type DeviceInvite, type Mesh, Plexus, type StorageModes } from "@efficimo/plexus";
import { type ChangeEvent, useEffect, useState } from "react";
import {
  createLocalLobby,
  downloadJson,
  forgetInviteInUrl,
  inviteFromUrl,
  inviteLink,
  maxDirectFromUrl,
  namespaceFromUrl,
  rememberName,
  storedName,
} from "./config.js";

const MODE_LABELS: Record<StorageModes["user"], string> = {
  indexeddb: "IndexedDB",
  encrypted: "stockage chiffré par phrase de passe",
  memory: "mémoire seulement — identité perdue à la fermeture",
  provided: "fournie par l'application",
  invited: "appareil invité — certificat signé par un autre appareil",
};

export default function App() {
  const [mesh, setMesh] = useState<Mesh | null>(null);
  const [name, setName] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [invite, setInvite] = useState<DeviceInvite | null>(null);
  const [inviteCode, setInviteCode] = useState<string | null>(null);
  const pendingInvite = inviteFromUrl();

  useEffect(() => {
    if (!mesh) return;
    // Retrait propre du lobby à la fermeture de l'onglet (au mieux : le lobby expire sinon).
    const onPageHide = () => void mesh.close();
    window.addEventListener("pagehide", onPageHide);
    const errors = mesh.diagnostics.errors.subscribe(({ context, error }) =>
      console.warn(`[plexus] ${context}`, error),
    );
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      errors.unsubscribe();
    };
  }, [mesh]);

  const run = async (action: () => Promise<void>) => {
    setError(null);
    try {
      await action();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const joinWith = async (importFile?: File) => {
    let restore: { backup: unknown; passphrase: string } | undefined;
    if (importFile) {
      if (!passphrase) throw new Error("Saisis la phrase de passe de la sauvegarde");
      restore = { backup: JSON.parse(await importFile.text()), passphrase };
    }
    const remembered = storedName();
    // Clé utilisateur et nœud partagés par les onglets du navigateur (un onglet porte le nœud).
    const m = await Plexus.connect(createLocalLobby(), {
      profile: remembered ? { name: remembered } : {},
      identity: { namespace: namespaceFromUrl(), passphrase: passphrase || undefined },
      restore,
      invite: restore ? undefined : pendingInvite,
      onInviteCode: setInviteCode,
      limits: { maxDirect: maxDirectFromUrl() },
    });
    if (pendingInvite) forgetInviteInUrl();
    const current = m.me.user.profile.getValue().name;
    // Appareil invité : le profil est celui de l'utilisateur, on ne le renomme pas.
    const displayName =
      typeof current === "string" && current
        ? current
        : `Architecte-${m.me.user.userId.slice(0, 4)}`;
    if (current !== displayName) await m.me.user.setProfile({ name: displayName });
    setName(displayName);
    setInviteCode(null);
    setMesh(m);
  };

  const createInvite = () =>
    run(async () => {
      if (!mesh) return;
      const created = await mesh.me.user.inviteDevice(
        mesh.me.user.holdsKey
          ? {
              confirm: ({ code, nodeId }) =>
                window.confirm(`Appareil ${nodeId.slice(0, 8)} : code ${code}. L'accepter ?`),
            }
          : {},
      );
      setInvite(created);
    });

  const onImport = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) void run(() => joinWith(file));
  };

  const exportIdentity = () =>
    run(async () => {
      if (!mesh) return;
      if (!passphrase) throw new Error("Saisis une phrase de passe pour chiffrer la sauvegarde");
      const backup = await mesh.me.user.exportBackup(passphrase);
      downloadJson(`plexus-user-${mesh.me.user.userId.slice(0, 8)}.json`, backup);
      setStatus("Sauvegarde téléchargée");
    });

  const rename = () =>
    run(async () => {
      if (!mesh || !name.trim()) return;
      await mesh.me.user.setProfile({ name: name.trim() });
      rememberName(name.trim());
      setStatus("Profil signé et publié");
    });

  const ping = () =>
    run(async () => {
      if (!mesh) return;
      const reached = await mesh.broadcast("PING", { at: Date.now() });
      setStatus(
        `PING diffusé par ${reached} pair${reached > 1 ? "s" : ""} direct${reached > 1 ? "s" : ""}`,
      );
    });

  const leave = async () => {
    await mesh?.close();
    setMesh(null);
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

  if (mesh) {
    return (
      <main>
        <h1>Plexus Demo (local)</h1>
        <p>
          Utilisateur <code>{mesh.me.user.userId}</code> — stockage :{" "}
          {MODE_LABELS[mesh.storage.user]} — {mesh.me.user.holdsKey ? "clé détenue" : "clé absente"}
          <br />
          Nœud du navigateur <code>{mesh.me.nodeId}</code> — <TabRoleLabel mesh={mesh} />
        </p>
        <p>
          <label>
            Nom <input value={name} onChange={(event) => setName(event.target.value)} />
          </label>{" "}
          <button type="button" onClick={rename}>
            Publier
          </button>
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
          <button type="button" onClick={exportIdentity} disabled={!mesh.me.user.holdsKey}>
            Exporter l'identité utilisateur
          </button>{" "}
          <button type="button" onClick={createInvite}>
            Inviter un appareil
          </button>
        </p>
        {invite && (
          <p>
            Lien d'invitation, usage unique, valable jusqu'à{" "}
            {new Date(invite.expiresAt).toLocaleTimeString()} :{" "}
            <a href={inviteLink(invite.token)}>sur un autre appareil</a> —{" "}
            <a href={inviteLink(invite.token, "invite")} target="_blank" rel="noreferrer">
              dans ce navigateur, comme un autre appareil
            </a>
          </p>
        )}
        {error && <p role="alert">{error}</p>}
        <ConstellationGraph mesh={mesh} />
        <UserList mesh={mesh} />
        <MessageLog mesh={mesh} />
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
      {pendingInvite && (
        <p>
          Invitation reçue : cet appareil rejoindra l'utilisateur qui l'a créée.
          {inviteCode && (
            <>
              {" "}
              Code à comparer avec l'invitant : <strong>{inviteCode}</strong>
            </>
          )}
        </p>
      )}
      <p>
        <button type="button" onClick={() => run(() => joinWith())}>
          {pendingInvite ? "Rejoindre avec l'invitation" : "Rejoindre la constellation"}
        </button>{" "}
        <label>
          Importer une identité utilisateur{" "}
          <input type="file" accept="application/json" onChange={onImport} />
        </label>
      </p>
    </main>
  );
}

/** Le rôle change si l'onglet qui porte le nœud se ferme : cet onglet peut le reprendre. */
function TabRoleLabel({ mesh }: { mesh: Mesh }) {
  const role = useObservableValue(mesh.me.role);
  return role === "gateway"
    ? "porté par cet onglet"
    : "porté par un autre onglet, cet onglet passe par lui";
}
