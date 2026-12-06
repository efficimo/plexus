import { MessageLog, useObservableValue } from "@efficimo/constellation";
import type { DeviceInvite, Mesh, StorageModes } from "@efficimo/plexus";
import { useState } from "react";
import { downloadJson, inviteLink, lobbyUrl } from "./config.js";

const STORAGE: Record<StorageModes["user"], string> = {
  indexeddb: "rangée dans ce navigateur (IndexedDB)",
  encrypted: "rangée chiffrée par ta phrase de passe",
  memory: "en mémoire seulement : perdue à la fermeture",
  provided: "fournie par l'application",
  invited: "sur un autre appareil, qui a certifié celui-ci",
};

/** Les coulisses : identité, appareils, et ce qui circule sur le réseau. */
export function Backstage({
  mesh,
  report,
}: {
  mesh: Mesh;
  report: (status: string | null, error?: string) => void;
}) {
  const role = useObservableValue(mesh.me.role);
  const [passphrase, setPassphrase] = useState("");
  const [device, setDevice] = useState<DeviceInvite | null>(null);

  const run = (action: () => Promise<void>) =>
    action().catch((err: Error) => report(null, err.message));

  return (
    <details className="backstage">
      <summary>Coulisses</summary>
      <div className="backstage-grid">
        <section>
          <h3>Identité</h3>
          <dl>
            <dt>Utilisateur</dt>
            <dd>
              <code>{mesh.me.user.userId}</code>
            </dd>
            <dt>Clé</dt>
            <dd>{STORAGE[mesh.storage.user]}</dd>
            <dt>Nœud du navigateur</dt>
            <dd>
              <code>{mesh.me.nodeId}</code>
              <br />
              {role === "gateway" ? "porté par cet onglet" : "porté par un autre onglet"}
            </dd>
            <dt>Lobby</dt>
            <dd>{lobbyUrl() ?? "aucun"}</dd>
          </dl>
          <label className="field">
            Phrase de passe de la sauvegarde
            <input
              type="password"
              autoComplete="off"
              value={passphrase}
              onChange={(event) => setPassphrase(event.target.value)}
            />
          </label>
          <div className="actions">
            <button
              type="button"
              className="secondary"
              disabled={!mesh.me.user.holdsKey || !passphrase}
              onClick={() =>
                run(async () => {
                  const backup = await mesh.me.user.exportBackup(passphrase);
                  downloadJson(`plexus-${mesh.me.user.userId.slice(0, 8)}.json`, backup);
                  report("Sauvegarde téléchargée.");
                })
              }
            >
              Télécharger une sauvegarde
            </button>
          </div>
        </section>
        <section>
          <h3>Appareils</h3>
          <p className="note">
            Un autre appareil rejoint ton compte : même nom, mêmes contacts, sans copier ta clé.
          </p>
          <div className="actions">
            <button
              type="button"
              className="secondary"
              onClick={() =>
                run(async () => {
                  setDevice(
                    await mesh.me.user.inviteDevice(
                      mesh.me.user.holdsKey
                        ? {
                            confirm: ({ code, nodeId }) =>
                              window.confirm(
                                `L'appareil ${nodeId.slice(0, 8)} affiche-t-il le code ${code} ?`,
                              ),
                          }
                        : {},
                    ),
                  );
                })
              }
            >
              Ajouter un appareil
            </button>
            <button
              type="button"
              className="secondary"
              onClick={() =>
                run(async () => {
                  const reached = await mesh.broadcast("PING", { at: Date.now() });
                  report(
                    `Signal envoyé à ${reached} voisin${reached > 1 ? "s" : ""} direct${reached > 1 ? "s" : ""}.`,
                  );
                })
              }
            >
              Envoyer un signal à tous
            </button>
          </div>
          {device && (
            <p className="note">
              Ouvre <a href={inviteLink(device.token)}>ce lien</a> sur l'autre appareil (valable une
              fois, jusqu'à {new Date(device.expiresAt).toLocaleTimeString("fr")}), ou{" "}
              <a href={inviteLink(device.token, "appareil")} target="_blank" rel="noreferrer">
                essaie-le dans ce navigateur
              </a>
              .
            </p>
          )}
        </section>
        <section className="wide">
          <h3>Ce qui circule</h3>
          <MessageLog mesh={mesh} className="log" />
        </section>
      </div>
    </details>
  );
}
