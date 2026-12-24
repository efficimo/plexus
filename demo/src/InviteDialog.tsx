import type { Mesh, MeshOffer, Peer } from "@efficimo/plexus";
import { useEffect, useRef, useState } from "react";
import { rawNamespace } from "./config.js";
import { encodeSignal, signalFromUrl, signalLink } from "./link.js";
import { QrCode } from "./QrCode.js";
import { canScan, QrScanner } from "./QrScanner.js";
import { ShareLink } from "./ShareLink.js";

interface Invitation {
  offer: MeshOffer;
  url: string;
  /** L'offre ouverte sous un autre jeu de clés : un second navigateur, pour essayer seul. */
  sameBrowserUrl: string;
}

const clock = new Intl.DateTimeFormat("fr", { hour: "2-digit", minute: "2-digit" });

/**
 * Inviter quelqu'un par lien ou QR code : lui passer l'offre, puis ouvrir sa réponse. La réponse peut
 * aussi arriver par un autre onglet de ce navigateur : le lien s'ouvre alors tout seul.
 */
export function InviteDialog({
  mesh,
  onClose,
  onLinked,
  acceptAnswer,
}: {
  mesh: Mesh;
  onClose: () => void;
  onLinked: (peer: Peer) => void;
  acceptAnswer: (encoded: string) => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [invitation, setInvitation] = useState<Invitation | null>(null);
  const [pasted, setPasted] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [scanning, setScanning] = useState(false);

  useEffect(() => {
    dialog.current?.showModal();
    let cancelled = false;
    let created: MeshOffer | undefined;
    (async () => {
      const offer = await mesh.createOffer();
      created = offer;
      if (cancelled) {
        void offer.cancel();
        return;
      }
      const encoded = encodeSignal(offer.signal);
      const ns = rawNamespace();
      setInvitation({
        offer,
        url: signalLink("offer", encoded),
        sameBrowserUrl: signalLink("offer", encoded, {
          ns: ns === "invite" ? "invite2" : "invite",
          back: ns,
        }),
      });
      offer.peer.then(onLinked, (err: Error) => {
        if (err.message !== "cancelled" && !cancelled) setError(errorText(err.message));
      });
    })().catch((err: Error) => setError(err.message));
    return () => {
      cancelled = true;
      // Fermé sans réponse : l'offre est abandonnée. Déjà répondue, l'annulation est sans effet.
      void created?.cancel();
    };
  }, [mesh, onLinked]);

  const openAnswer = async (text: string) => {
    const link = signalFromUrl(text);
    if (link?.kind !== "answer") {
      setError("Ce n'est pas une réponse. Il faut le lien ou le code affiché chez ton invité.");
      return;
    }
    setScanning(false);
    setBusy(true);
    setError(null);
    try {
      await acceptAnswer(link.encoded);
    } catch (err) {
      setError(errorText((err as Error).message));
    } finally {
      setBusy(false);
    }
  };

  return (
    <dialog ref={dialog} className="invite" onClose={onClose} aria-labelledby="invite-title">
      <header>
        <h2 id="invite-title">Inviter quelqu'un</h2>
        <button type="button" className="close" onClick={onClose} aria-label="Fermer">
          ×
        </button>
      </header>
      <ol className="steps">
        <li>
          <h3>Fais-lui scanner ce code, ou envoie-lui le lien</h3>
          {invitation ? (
            <>
              <QrCode text={invitation.url} label="QR code de l'invitation" />
              <ShareLink url={invitation.url} title="Invitation Plexus" />
              <p className="note">
                Il ne sert qu'une fois, jusqu'à {clock.format(invitation.offer.expiresAt)}. Garde
                cette page ouverte en attendant.
              </p>
            </>
          ) : (
            <p className="note">Préparation du lien…</p>
          )}
        </li>
        <li>
          <h3>Scanne sa réponse, ou ouvre le lien qu'il te renvoie</h3>
          {canScan() && (
            <button
              type="button"
              className="primary"
              disabled={!invitation || busy}
              onClick={() => {
                setError(null);
                setScanning(!scanning);
              }}
            >
              {scanning ? "Arrêter la caméra" : "Scanner la réponse"}
            </button>
          )}
          {scanning && <QrScanner onText={(text) => void openAnswer(text)} />}
          <p className="note">
            Un lien ouvert dans ce navigateur vous relie aussitôt. Tu peux aussi le coller ici.
          </p>
          <form
            className="paste"
            onSubmit={(event) => {
              event.preventDefault();
              void openAnswer(pasted);
            }}
          >
            <input
              type="url"
              placeholder="Lien de réponse"
              aria-label="Lien de réponse"
              value={pasted}
              onChange={(event) => setPasted(event.target.value)}
            />
            <button type="submit" disabled={!pasted || busy}>
              Relier
            </button>
          </form>
        </li>
      </ol>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {invitation && (
        <footer>
          <a href={invitation.sameBrowserUrl} target="_blank" rel="noreferrer">
            Essayer seul : ouvrir l'invitation dans un nouvel onglet, comme un autre navigateur
          </a>
        </footer>
      )}
    </dialog>
  );
}

/** Les raisons de Plexus, dites pour l'utilisateur. */
export function errorText(reason: string): string {
  if (/expired/i.test(reason)) return "Le lien a expiré. Crée une nouvelle invitation.";
  if (/No pending offer|already answered/i.test(reason)) {
    return "Cette invitation a déjà servi ou a été fermée. Crée-en une nouvelle.";
  }
  if (/timed out/i.test(reason)) {
    return "La connexion n'a pas abouti à temps : vos réseaux ne se joignent peut-être pas directement.";
  }
  if (/refused|rejected/i.test(reason)) return "La connexion a été refusée.";
  if (/not addressed/i.test(reason)) {
    return "Ce lien ne s'adresse pas à ce navigateur : il doit s'ouvrir chez la personne qui l'attend.";
  }
  return reason;
}
