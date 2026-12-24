import { useObservableValue } from "@efficimo/constellation";
import { inspectSignal, type Mesh, type Peer, Plexus } from "@efficimo/plexus";
import { useCallback, useEffect, useRef, useState } from "react";
import { Backstage } from "./Backstage.js";
import { ChatDock } from "./ChatDock.js";
import { useChat } from "./chat.js";
import {
  createLobby,
  forgetInviteInUrl,
  inviteFromUrl,
  maxDirectFromUrl,
  namespaceFromUrl,
  rememberName,
} from "./config.js";
import { errorText, InviteDialog } from "./InviteDialog.js";
import {
  backFromUrl,
  decodeSignal,
  encodeSignal,
  forgetSignalInUrl,
  type LinkKind,
  signalFromUrl,
  signalLink,
} from "./link.js";
import { People } from "./People.js";
import { QrCode } from "./QrCode.js";
import { ShareLink } from "./ShareLink.js";
import { SkyMap } from "./SkyMap.js";
import { type EnterOptions, Welcome } from "./Welcome.js";

const peerName = (peer: Peer) => {
  const name = peer.user.profile.getValue().name;
  return typeof name === "string" && name ? name : "ton invité";
};

const nodeName = (metadata: Record<string, unknown>) =>
  typeof metadata.name === "string" && metadata.name ? metadata.name : "ce contact";

/** Une réponse signée ne dit pas à qui elle s'adresse : seule l'erreur de Plexus le révèle. */
function misplacedAnswer(err: Error): Error {
  if (/not addressed/i.test(err.message)) {
    return new Error(
      "C'est ta propre réponse : c'est à la personne qui t'a invité de l'ouvrir. Si vous êtes déjà reliés, il n'y a plus rien à faire.",
    );
  }
  if (/unauthenticated/i.test(err.message)) {
    return new Error(
      "Ce lien de réponse doit s'ouvrir dans le navigateur qui a créé l'invitation. Si c'est bien celui-ci, le lien est abîmé : demande-le à nouveau.",
    );
  }
  return err;
}

/** La réponse à une invitation, à renvoyer à qui l'a envoyée. */
interface Answer {
  url: string;
  to: string;
  linked: boolean;
}

export default function App() {
  const [mesh, setMesh] = useState<Mesh | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [inviteCode, setInviteCode] = useState<string | null>(null);
  const [pendingSignal] = useState(signalFromUrl);
  const [deviceInvite] = useState(inviteFromUrl);
  /** Qui invite, d'après l'offre signée du lien. */
  const [inviter, setInviter] = useState<string | null>(null);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const entering = useRef(false);

  const report = useCallback((next: string | null, failure?: string) => {
    setStatus(next);
    setError(failure ?? null);
  }, []);

  useEffect(() => {
    if (pendingSignal?.kind !== "offer") return;
    (async () => {
      const info = await inspectSignal(decodeSignal(pendingSignal.encoded));
      const name = info.kind === "offer" && info.format === "signed" && info.from.metadata.name;
      setInviter(typeof name === "string" && name ? name : null);
    })().catch((err: Error) =>
      setError(
        /expired/i.test(err.message)
          ? errorText(err.message)
          : "Ce lien d'invitation est abîmé. Demande à ton contact de le renvoyer.",
      ),
    );
  }, [pendingSignal]);

  useEffect(() => {
    if (!mesh) return;
    // Retrait propre à la fermeture de l'onglet (au mieux).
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

  /** Une offre reçue : on y répond. La réponse à une de nos offres : le lien s'ouvre. */
  const acceptLink = useCallback(
    async (m: Mesh, kind: LinkKind, encoded: string) => {
      const signal = decodeSignal(encoded);
      const info = await inspectSignal(signal);
      if (info.kind === "offer" && info.format === "signed") {
        // Un lien rouvert au mauvais endroit : dire lequel, plutôt que l'erreur brute.
        const known = m.port.nodes.getValue()[info.from.nodeId];
        if (known?.state === "connected") {
          report(`Tu es déjà relié à ${nodeName(known.metadata)}.`);
          return;
        }
        if (info.from.nodeId === m.me.nodeId) {
          throw new Error(
            "C'est ton propre lien d'invitation : envoie-le à la personne que tu invites. Les onglets et les fenêtres privées d'un même navigateur partagent ton identité : pour jouer deux personnes, utilise un autre navigateur, ou « Essayer seul » dans la fenêtre d'invitation.",
          );
        }
      }
      const accepted = await m.acceptSignal(signal).catch((err: Error) => {
        throw info.kind === "answer" ? misplacedAnswer(err) : err;
      });
      if (accepted.kind === "connected") {
        report(`Relié à ${peerName(accepted.peer)}.`);
        return;
      }
      if (kind !== "offer") throw new Error("Ce lien n'est pas une invitation.");
      const to =
        typeof accepted.from?.metadata.name === "string" && accepted.from.metadata.name
          ? accepted.from.metadata.name
          : "ton contact";
      const url = signalLink("answer", encodeSignal(accepted.signal), { ns: backFromUrl() });
      setAnswer({ url, to, linked: false });
      accepted.peer.then(
        () => setAnswer((current) => current && { ...current, linked: true }),
        (err: Error) => report(null, errorText(err.message)),
      );
    },
    [report],
  );

  const enter = useCallback(
    async ({ name, passphrase, importFile }: EnterOptions) => {
      if (entering.current) return;
      entering.current = true;
      setBusy(true);
      setError(null);
      try {
        let restore: { backup: unknown; passphrase: string } | undefined;
        if (importFile) {
          if (!passphrase) throw new Error("Saisis la phrase de passe de la sauvegarde.");
          restore = { backup: JSON.parse(await importFile.text()), passphrase };
        }
        const chosen = name.trim();
        // Clé utilisateur et nœud partagés par les onglets du navigateur (un onglet porte le nœud).
        const options = {
          profile: chosen ? { name: chosen } : {},
          identity: { namespace: namespaceFromUrl(), passphrase: passphrase || undefined },
          restore,
          invite: restore ? undefined : deviceInvite,
          onInviteCode: setInviteCode,
          limits: { maxDirect: maxDirectFromUrl() },
        };
        const lobby = createLobby();
        const m = await (lobby ? Plexus.connect(lobby, options) : Plexus.connect(options));
        if (deviceInvite) forgetInviteInUrl();
        const current = m.me.user.profile.getValue().name;
        const fallback = typeof current === "string" && current ? current : "";
        const final = chosen || fallback || `Voyageur ${m.me.user.userId.slice(0, 4)}`;
        if (m.me.user.holdsKey && final !== current) await m.me.user.setProfile({ name: final });
        if (chosen) rememberName(chosen);
        setMesh(m);
        if (pendingSignal) {
          forgetSignalInUrl();
          await acceptLink(m, pendingSignal.kind, pendingSignal.encoded).catch((err: Error) =>
            report(null, errorText(err.message)),
          );
        }
      } catch (err) {
        setError(errorText((err as Error).message));
        entering.current = false;
      } finally {
        setBusy(false);
      }
    },
    [acceptLink, deviceInvite, pendingSignal, report],
  );

  // La réponse à une invitation s'ouvre chez celui qui l'a créée : il a déjà son identité.
  useEffect(() => {
    if (pendingSignal?.kind === "answer") void enter({ name: "", passphrase: "" });
  }, [pendingSignal, enter]);

  if (!mesh) {
    return (
      <Welcome
        signal={pendingSignal?.kind}
        inviter={inviter}
        deviceInvite={deviceInvite !== undefined}
        inviteCode={inviteCode}
        busy={busy}
        error={error}
        onEnter={(options) => void enter(options)}
      />
    );
  }
  return (
    <Shell
      mesh={mesh}
      answer={answer}
      status={status}
      error={error}
      report={report}
      acceptLink={acceptLink}
      onLeave={async () => {
        await mesh.close();
        entering.current = false;
        setAnswer(null);
        report(null);
        setMesh(null);
      }}
    />
  );
}

function Shell({
  mesh,
  answer,
  status,
  error,
  report,
  acceptLink,
  onLeave,
}: {
  mesh: Mesh;
  answer: Answer | null;
  status: string | null;
  error: string | null;
  report: (status: string | null, error?: string) => void;
  acceptLink: (m: Mesh, kind: LinkKind, encoded: string) => Promise<void>;
  onLeave: () => Promise<void>;
}) {
  const chat = useChat(mesh);
  const profile = useObservableValue(mesh.me.user.profile);
  const myName = typeof profile.name === "string" && profile.name ? profile.name : "toi";
  const [inviting, setInviting] = useState(false);

  // Les messages d'état s'effacent d'eux-mêmes ; les erreurs restent jusqu'à leur fermeture.
  useEffect(() => {
    if (!status) return;
    const timer = setTimeout(() => report(null), 5_000);
    return () => clearTimeout(timer);
  }, [status, report]);

  const onLinked = useCallback(
    (peer: Peer) => {
      setInviting(false);
      report(`Relié à ${peerName(peer)}.`);
    },
    [report],
  );

  return (
    <div className="app">
      <header className="topbar">
        <span className="brand">Plexus</span>
        <NameField mesh={mesh} name={myName} report={report} />
        <div className="topbar-actions">
          <button type="button" className="primary" onClick={() => setInviting(true)}>
            Inviter quelqu'un
          </button>
          <button type="button" className="quiet" onClick={() => void onLeave()}>
            Quitter
          </button>
        </div>
      </header>

      {answer && (
        <section className="banner answer" aria-live="polite">
          {answer.linked ? (
            <p>
              Tu es relié à <strong>{answer.to}</strong>.
            </p>
          ) : (
            <>
              <h2>Dernière étape : montre ce code à {answer.to}, ou renvoie-lui le lien</h2>
              <QrCode text={answer.url} label="QR code de la réponse" />
              <ShareLink url={answer.url} title="Réponse Plexus" />
              <p className="note">
                Vous serez reliés dès que {answer.to} aura scanné le code ou ouvert le lien.
              </p>
            </>
          )}
        </section>
      )}
      {error && (
        <p className="banner error" role="alert">
          {error}
          <button type="button" className="close" onClick={() => report(null)} aria-label="Fermer">
            ×
          </button>
        </p>
      )}

      <main className="stage">
        <SkyMap mesh={mesh} myName={myName} />
        <People mesh={mesh} chat={chat} onInvite={() => setInviting(true)} />
      </main>

      <Backstage mesh={mesh} report={report} />

      {status && (
        <p className="toast" role="status">
          {status}
        </p>
      )}
      {inviting && (
        <InviteDialog
          mesh={mesh}
          onClose={() => setInviting(false)}
          onLinked={onLinked}
          acceptAnswer={(encoded) => acceptLink(mesh, "answer", encoded)}
        />
      )}
      <ChatDock mesh={mesh} chat={chat} />
    </div>
  );
}

/** Le nom publié dans le profil signé : enregistré en quittant le champ, ou avec Entrée. */
function NameField({
  mesh,
  name,
  report,
}: {
  mesh: Mesh;
  name: string;
  report: (status: string | null, error?: string) => void;
}) {
  const [draft, setDraft] = useState(name);
  useEffect(() => setDraft(name), [name]);
  const save = async () => {
    const next = draft.trim();
    if (!next || next === name) {
      setDraft(name);
      return;
    }
    try {
      await mesh.me.user.setProfile({ name: next });
      rememberName(next);
      report("Nom enregistré : les autres le voient déjà.");
    } catch (err) {
      setDraft(name);
      report(null, (err as Error).message);
    }
  };
  return (
    <label className="name-field">
      <span>Tu es</span>
      <input
        value={draft}
        maxLength={40}
        disabled={!mesh.me.user.holdsKey}
        title={
          mesh.me.user.holdsKey
            ? "Modifier ton nom"
            : "Le nom se change sur l'appareil qui a ta clé"
        }
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => void save()}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
          if (event.key === "Escape") {
            setDraft(name);
            event.currentTarget.blur();
          }
        }}
      />
    </label>
  );
}
