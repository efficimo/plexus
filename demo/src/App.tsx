import {
  ConstellationGraph,
  MessageLog,
  UserList,
  useObservableValue,
} from "@efficimo/constellation";
import {
  type DeviceInvite,
  type Mesh,
  type Peer,
  Plexus,
  type SignalMessage,
  type StorageModes,
} from "@efficimo/plexus";
import { type ChangeEvent, useEffect, useState } from "react";
import {
  createLobby,
  downloadJson,
  forgetInviteInUrl,
  inviteFromUrl,
  inviteLink,
  lobbyUrl,
  maxDirectFromUrl,
  namespaceFromUrl,
  rawNamespace,
  rememberName,
  storedName,
} from "./config.js";
import {
  backFromUrl,
  decodeSignal,
  encodeSignal,
  forgetSignalInUrl,
  type LinkKind,
  signalFromUrl,
  signalLink,
} from "./link.js";

/** Une offre de lien en attente de sa réponse. */
interface PendingLink {
  url: string;
  /** Ouvre l'offre dans ce navigateur, sous un autre jeu de clés : comme un autre navigateur. */
  sameBrowserUrl: string;
  expiresAt: number;
  cancel: () => Promise<boolean>;
}

const peerName = (peer: Peer) => {
  const name = peer.user.profile.getValue().name;
  return typeof name === "string" && name ? name : peer.nodeId.slice(0, 8);
};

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
  const [pendingSignal] = useState(signalFromUrl);
  /** Qui invite, d'après l'offre du lien : non vérifié avant `acceptSignal`. */
  const [inviter, setInviter] = useState<string | null>(null);
  const [offerLink, setOfferLink] = useState<PendingLink | null>(null);
  const [answerLink, setAnswerLink] = useState<string | null>(null);
  const [pastedAnswer, setPastedAnswer] = useState("");

  useEffect(() => {
    if (pendingSignal?.kind !== "offer") return;
    decodeSignal(pendingSignal.encoded).then(
      (signal) => {
        const name = (signal as SignalMessage).fromUser?.profile?.metadata?.name;
        setInviter(typeof name === "string" ? name : "un nœud inconnu");
      },
      (err: Error) => setError(err.message),
    );
  }, [pendingSignal]);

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
    const options = {
      profile: remembered ? { name: remembered } : {},
      identity: { namespace: namespaceFromUrl(), passphrase: passphrase || undefined },
      restore,
      invite: restore ? undefined : pendingInvite,
      onInviteCode: setInviteCode,
      limits: { maxDirect: maxDirectFromUrl() },
    };
    const lobby = createLobby();
    const m = await (lobby ? Plexus.connect(lobby, options) : Plexus.connect(options));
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
    if (pendingSignal) {
      forgetSignalInUrl();
      await acceptLink(m, pendingSignal.kind, pendingSignal.encoded);
    }
  };

  /** Une offre reçue : on y répond. Une réponse à notre offre : le lien s'ouvre. */
  const acceptLink = async (m: Mesh, kind: LinkKind, encoded: string) => {
    const accepted = await m.acceptSignal(await decodeSignal(encoded));
    if (accepted.kind === "connected") {
      setOfferLink(null);
      setStatus(`Relié à ${peerName(accepted.peer)}`);
      return;
    }
    if (kind !== "offer") throw new Error("Ce lien n'est pas une invitation");
    const back = backFromUrl();
    setAnswerLink(signalLink("answer", await encodeSignal(accepted.signal), { ns: back }));
    setStatus(`Invitation de ${accepted.from.metadata.name ?? accepted.from.nodeId} acceptée`);
    accepted.peer.then(
      (peer) => {
        setAnswerLink(null);
        setStatus(`Relié à ${peerName(peer)}`);
      },
      (err: Error) => setError(`Lien non établi : ${err.message}`),
    );
  };

  const inviteByLink = () =>
    run(async () => {
      if (!mesh) return;
      await offerLink?.cancel();
      const offer = await mesh.createOffer();
      const encoded = await encodeSignal(offer.signal);
      const ns = rawNamespace();
      setOfferLink({
        url: signalLink("offer", encoded),
        sameBrowserUrl: signalLink("offer", encoded, {
          ns: ns === "lien" ? "lien2" : "lien",
          back: ns,
        }),
        expiresAt: offer.expiresAt,
        cancel: offer.cancel,
      });
      offer.peer.then(
        (peer) => {
          setOfferLink((current) => (current?.expiresAt === offer.expiresAt ? null : current));
          setStatus(`Relié à ${peerName(peer)}`);
        },
        (err: Error) => {
          if (err.message !== "cancelled") setError(`Invitation par lien : ${err.message}`);
        },
      );
    });

  const applyPastedAnswer = () =>
    run(async () => {
      if (!mesh) return;
      const link = signalFromUrl(pastedAnswer);
      if (link?.kind !== "answer") throw new Error("Colle le lien de réponse reçu");
      await acceptLink(mesh, "answer", link.encoded);
      setPastedAnswer("");
    });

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
    setOfferLink(null);
    setAnswerLink(null);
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
        <h1>Plexus Demo</h1>
        <p>
          <LobbyLabel />
          <br />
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
          </button>{" "}
          <button type="button" onClick={inviteByLink}>
            Inviter par lien
          </button>
        </p>
        {offerLink && (
          <section>
            <p>
              Lien d'invitation, usage unique, valable jusqu'à{" "}
              {new Date(offerLink.expiresAt).toLocaleTimeString()} :{" "}
              <CopyLink url={offerLink.url} label="à envoyer" /> —{" "}
              <a href={offerLink.sameBrowserUrl} target="_blank" rel="noreferrer">
                l'ouvrir dans ce navigateur, comme un autre navigateur
              </a>
              <br />
              <small>
                Garde cet onglet ouvert. Le destinataire te renverra un lien de réponse : ouvre-le
                dans ce navigateur, ou colle-le ici.
              </small>
            </p>
            <p>
              <input
                placeholder="Lien de réponse"
                value={pastedAnswer}
                onChange={(event) => setPastedAnswer(event.target.value)}
              />{" "}
              <button type="button" onClick={applyPastedAnswer} disabled={!pastedAnswer}>
                Ouvrir le lien
              </button>{" "}
              <button
                type="button"
                onClick={() =>
                  run(async () => {
                    await offerLink.cancel();
                    setOfferLink(null);
                  })
                }
              >
                Annuler
              </button>
            </p>
          </section>
        )}
        {answerLink && (
          <p>
            Renvoie ce lien de réponse à qui t'a invité :{" "}
            <CopyLink url={answerLink} label="réponse" />
            <br />
            <small>Le lien s'ouvrira dès qu'il l'aura ouvert.</small>
          </p>
        )}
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
      <h1>Plexus Demo</h1>
      <p>
        <LobbyLabel />
      </p>
      {pendingSignal?.kind === "offer" && (
        <p>
          Invitation par lien
          {inviter && (
            <>
              {" "}
              de <strong>{inviter}</strong>
            </>
          )}{" "}
          : rejoins la constellation pour l'accepter. Tu obtiendras un lien de réponse à lui
          renvoyer.
        </p>
      )}
      {pendingSignal?.kind === "answer" && (
        <p>Réponse à ton invitation par lien : rejoins la constellation pour ouvrir le lien.</p>
      )}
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

function LobbyLabel() {
  const url = lobbyUrl();
  return url ? (
    <>
      Lobby : <code>{url}</code>
    </>
  ) : (
    <>Sans lobby : les nœuds se relient par lien, puis se découvrent par le maillage.</>
  );
}

/** Un lien à transmettre : à copier, ou à ouvrir. */
function CopyLink({ url, label }: { url: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <>
      <a href={url} target="_blank" rel="noreferrer">
        {label}
      </a>{" "}
      <button
        type="button"
        onClick={() =>
          navigator.clipboard.writeText(url).then(
            () => setCopied(true),
            () => setCopied(false),
          )
        }
      >
        {copied ? "Copié" : "Copier"}
      </button>{" "}
      <small>({url.length} caractères)</small>
    </>
  );
}
