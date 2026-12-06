import type { Stamps, UserSummary } from "@efficimo/plexus";
import { useEffect, useState } from "react";
import { displayName } from "./NodeCard.js";
import type { MessageLogProps } from "./types.js";

interface LogEntry {
  id: string;
  kind: "message" | "request" | "response";
  type: string;
  /** Nom de l'utilisateur vérifié de l'émetteur, à défaut le début de son `nodeId`. */
  from: string;
  to: string;
  at: number;
}

export function MessageLog({ mesh, maxEntries = 50, className }: MessageLogProps) {
  const [log, setLog] = useState<LogEntry[]>([]);

  useEffect(() => {
    const push = (entry: Omit<LogEntry, "id" | "at">) => {
      setLog((previous) =>
        [{ ...entry, id: crypto.randomUUID(), at: Date.now() }, ...previous].slice(0, maxEntries),
      );
    };
    const fromStamps = (kind: LogEntry["kind"], stamps: Stamps, user?: UserSummary) =>
      push({
        kind,
        type: stamps.type,
        from: user ? displayName(user.userId, user.metadata) : stamps.from.slice(0, 8),
        to: stamps.to,
      });
    const subscriptions = [
      mesh.messages.subscribe(({ from, type }) =>
        push({
          kind: "message",
          type,
          from: displayName(from.user.userId, from.user.profile.getValue()),
          to: mesh.me.nodeId,
        }),
      ),
      // Requêtes et réponses : flux bas niveau du `Plexus`, la façade les traite par `handle`.
      mesh.plexus.onRequest.subscribe(({ stamps, user }) => fromStamps("request", stamps, user)),
      mesh.plexus.onResponse.subscribe(({ stamps }) => fromStamps("response", stamps)),
    ];
    return () => {
      for (const subscription of subscriptions) subscription.unsubscribe();
    };
  }, [mesh, maxEntries]);

  return (
    <aside className={className}>
      <h2>Messages</h2>
      <ol>
        {log.map((entry) => (
          <li key={entry.id} data-kind={entry.kind}>
            <time>{new Date(entry.at).toLocaleTimeString()}</time> <span>{entry.kind}</span>{" "}
            <strong>{entry.type}</strong>{" "}
            <span>
              {entry.from} → {entry.to.slice(0, 8)}
            </span>
          </li>
        ))}
      </ol>
    </aside>
  );
}
