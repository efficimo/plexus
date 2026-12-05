import type { Stamps } from "@efficimo/plexus";
import { useEffect, useState } from "react";
import type { MessageLogProps } from "./types.js";

interface LogEntry {
  id: string;
  kind: "message" | "request" | "response";
  stamps: Stamps;
  at: number;
}

export function MessageLog({ node, maxEntries = 50, className }: MessageLogProps) {
  const [log, setLog] = useState<LogEntry[]>([]);

  useEffect(() => {
    const push = (kind: LogEntry["kind"], stamps: Stamps) => {
      const entry = { id: crypto.randomUUID(), kind, stamps, at: Date.now() };
      setLog((previous) => [entry, ...previous].slice(0, maxEntries));
    };
    const subscriptions = [
      node.onMessageReceived.subscribe(({ stamps }) => push("message", stamps)),
      node.onRequest.subscribe(({ stamps }) => push("request", stamps)),
      node.onResponse.subscribe(({ stamps }) => push("response", stamps)),
    ];
    return () => {
      for (const subscription of subscriptions) subscription.unsubscribe();
    };
  }, [node, maxEntries]);

  return (
    <aside className={className}>
      <h2>Messages</h2>
      <ol>
        {log.map((entry) => (
          <li key={entry.id} data-kind={entry.kind}>
            <time>{new Date(entry.at).toLocaleTimeString()}</time> <span>{entry.kind}</span>{" "}
            <strong>{entry.stamps.type}</strong>{" "}
            <span>
              {entry.stamps.from.slice(0, 8)} → {entry.stamps.to.slice(0, 8)}
            </span>
          </li>
        ))}
      </ol>
    </aside>
  );
}
