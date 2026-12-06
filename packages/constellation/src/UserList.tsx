import { useEffect, useState } from "react";
import { useSeen } from "./hooks/useSeen.js";
import { displayName } from "./NodeCard.js";
import type { UserListProps } from "./types.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** « à l'instant », « il y a 5 min », « il y a 3 h », « il y a 2 j ». */
export function seenAgo(lastSeen: number, now = Date.now()): string {
  const elapsed = Math.max(0, now - lastSeen);
  if (elapsed < MINUTE) return "à l'instant";
  if (elapsed < HOUR) return `il y a ${Math.floor(elapsed / MINUTE)} min`;
  if (elapsed < DAY) return `il y a ${Math.floor(elapsed / HOUR)} h`;
  return `il y a ${Math.floor(elapsed / DAY)} j`;
}

/** Le carnet des utilisateurs vus (`mesh.seen`) : en ligne, ou vu il y a… */
export function UserList({ mesh, maxEntries, className }: UserListProps) {
  const seen = useSeen(mesh);
  // « il y a… » vieillit sans que le carnet change : un rendu par minute suffit.
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), MINUTE);
    return () => clearInterval(timer);
  }, []);
  const users = maxEntries === undefined ? seen : seen.slice(0, maxEntries);

  return (
    <aside className={className}>
      <h2>Utilisateurs</h2>
      <ul>
        {users.map((user) => (
          <li key={user.userId} data-online={user.online}>
            <strong title={`Utilisateur ${user.userId}`}>
              {displayName(user.userId, user.profile)}
            </strong>{" "}
            <span>{user.online ? "en ligne" : `vu ${seenAgo(user.lastSeen, now)}`}</span>
          </li>
        ))}
      </ul>
    </aside>
  );
}
