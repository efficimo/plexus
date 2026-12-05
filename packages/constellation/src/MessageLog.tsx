import type { Stamps } from "@efficimo/plexus";
import { useEffect, useState } from "react";
import type { MessageLogProps } from "./types.js";

interface LogEntry {
  id: string;
  type: "received" | "forwarded" | "dropped";
  stamps: Stamps;
  at: number;
}

export function MessageLog({ node, maxEntries = 50, className }: MessageLogProps) {
  const [log, setLog] = useState<LogEntry[]>([]);

  useEffect(() => {
    const push = (entry: LogEntry) => {
      setLog((prev) => [entry, ...prev].slice(0, maxEntries));
    };
    const s1 = node.onMessageReceived.subscribe(({ stamps }) =>
      push({ id: crypto.randomUUID(), type: "received", stamps, at: Date.now() }),
    );
    const s2 = node.onMessageForwarded.subscribe(({ msgId, from, to }) =>
      push({
        id: msgId,
        type: "forwarded",
        stamps: { from, to, type: "—" },
        at: Date.now(),
      }),
    );
    const s3 = node.onMessageDropped.subscribe(({ msgId, reason }) =>
      push({
        id: msgId,
        type: "dropped",
        stamps: { from: "?", to: "?", type: reason },
        at: Date.now(),
      }),
    );
    return () => {
      s1.unsubscribe();
      s2.unsubscribe();
      s3.unsubscribe();
    };
  }, [node, maxEntries]);

  return (
    <aside className={className}>
      <h2>Messages</h2>
      <ol>
        {log.map((entry) => (
          <li key={`${entry.id}-${entry.at}`} data-type={entry.type}>
            <time>{new Date(entry.at).toLocaleTimeString()}</time>
            <span>{entry.type}</span>
            <span>{entry.stamps.type}</span>
            <span>
              {entry.stamps.from.slice(0, 8)} → {entry.stamps.to.slice(0, 8)}
            </span>
          </li>
        ))}
      </ol>
    </aside>
  );
}
