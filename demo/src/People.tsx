import { displayName, seenAgo, useSeen } from "@efficimo/constellation";
import type { Mesh } from "@efficimo/plexus";
import { useEffect, useState } from "react";
import type { ChatState } from "./chat.js";

/** Les personnes vues, en ligne d'abord ; un bouton ouvre la discussion avec chacune. */
export function People({
  mesh,
  chat,
  onInvite,
}: {
  mesh: Mesh;
  chat: ChatState;
  onInvite: () => void;
}) {
  const seen = useSeen(mesh).filter((user) => user.userId !== mesh.me.user.userId);
  // « vu il y a… » vieillit sans que le carnet change.
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);

  return (
    <section className="people" aria-labelledby="people-title">
      <h2 id="people-title">Personnes</h2>
      {seen.length === 0 ? (
        <div className="empty">
          <p>Personne pour l'instant.</p>
          <button type="button" className="secondary" onClick={onInvite}>
            Inviter quelqu'un
          </button>
        </div>
      ) : (
        <ul>
          {seen.map((user) => {
            const name = displayName(user.userId, user.profile);
            const unread = chat.unread[user.userId] ?? 0;
            const hasThread = (chat.threads[user.userId]?.length ?? 0) > 0;
            return (
              <li key={user.userId} data-online={user.online}>
                <span className="presence" aria-hidden="true" />
                <span className="who">
                  <strong title={`Utilisateur ${user.userId}`}>{name}</strong>
                  <small>{user.online ? "en ligne" : `vu ${seenAgo(user.lastSeen, now)}`}</small>
                </span>
                <button
                  type="button"
                  className="write"
                  disabled={!user.online && !hasThread}
                  onClick={() => chat.openWith(user.userId)}
                  aria-label={`Écrire à ${name}${unread ? `, ${unread} message${unread > 1 ? "s" : ""} non lu${unread > 1 ? "s" : ""}` : ""}`}
                >
                  Écrire
                  {unread > 0 && <span className="badge">{unread}</span>}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
