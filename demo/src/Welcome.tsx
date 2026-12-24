import { type ChangeEvent, type FormEvent, useState } from "react";
import { lobbyUrl, storedName } from "./config.js";
import type { LinkKind } from "./link.js";

export interface EnterOptions {
  name: string;
  passphrase: string;
  importFile?: File;
}

/**
 * L'accueil : une seule action, qui dépend de ce que l'URL apporte. Une invitation par lien, une
 * invitation d'appareil, ou rien : on entre dans le réseau.
 */
export function Welcome({
  signal,
  inviter,
  deviceInvite,
  inviteCode,
  busy,
  error,
  onEnter,
}: {
  signal?: LinkKind;
  inviter: string | null;
  deviceInvite: boolean;
  inviteCode: string | null;
  busy: boolean;
  error: string | null;
  onEnter: (options: EnterOptions) => void;
}) {
  const [name, setName] = useState(storedName() ?? "");
  const [passphrase, setPassphrase] = useState("");

  const submit = (event: FormEvent) => {
    event.preventDefault();
    onEnter({ name, passphrase });
  };
  const onImport = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) onEnter({ name, passphrase, importFile: file });
  };

  const title =
    signal === "offer"
      ? `${inviter ?? "Quelqu'un"} t'invite`
      : signal === "answer"
        ? "Ouverture du lien…"
        : deviceInvite
          ? "Ajouter cet appareil"
          : "Plexus";
  const action =
    signal === "offer"
      ? "Accepter l'invitation"
      : deviceInvite
        ? "Ajouter cet appareil"
        : "Entrer dans le réseau";

  return (
    <main className="welcome">
      <div className="welcome-sky" aria-hidden="true" />
      <form className="welcome-card" onSubmit={submit}>
        <h1>{title}</h1>
        <p className="lede">
          {signal === "offer"
            ? "Accepte pour relier ton navigateur au sien, directement. Tu obtiendras ensuite un code à lui montrer, ou un lien à lui renvoyer."
            : signal === "answer"
              ? "La réponse à ton invitation est arrivée : le lien s'ouvre."
              : deviceInvite
                ? "Cet appareil rejoindra ton compte, sans que ta clé quitte l'autre appareil."
                : "Des navigateurs reliés entre eux, sans serveur au milieu. Entre, puis invite quelqu'un par lien."}
        </p>
        {deviceInvite && inviteCode && (
          <p className="code">
            Code à comparer avec l'autre appareil : <strong>{inviteCode}</strong>
          </p>
        )}
        {!deviceInvite && signal !== "answer" && (
          <label className="field">
            Ton nom
            <input
              value={name}
              autoComplete="nickname"
              maxLength={40}
              placeholder="Comment les autres te verront"
              onChange={(event) => setName(event.target.value)}
            />
          </label>
        )}
        {signal !== "answer" && (
          <button type="submit" className="primary" disabled={busy}>
            {busy ? "Connexion…" : action}
          </button>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <details className="options">
          <summary>Options</summary>
          <label className="field">
            Phrase de passe
            <input
              type="password"
              autoComplete="off"
              value={passphrase}
              onChange={(event) => setPassphrase(event.target.value)}
            />
            <small>
              Protège ta clé si ce navigateur ne peut pas la ranger seul, et ouvre une sauvegarde.
            </small>
          </label>
          <label className="field file">
            Reprendre une identité sauvegardée
            <input type="file" accept="application/json" onChange={onImport} />
          </label>
          <p className="note">
            {lobbyUrl() ? (
              <>
                Lobby : <code>{lobbyUrl()}</code>
              </>
            ) : (
              "Sans lobby : on se relie par lien, puis le réseau se découvre de proche en proche."
            )}
          </p>
        </details>
      </form>
    </main>
  );
}
