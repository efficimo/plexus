import { displayName, useSeen } from "@efficimo/constellation";
import type { Mesh } from "@efficimo/plexus";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { type ChatLine, type ChatState, MAX_CHAT_LENGTH } from "./chat.js";

/** Les fenêtres de discussion ouvertes, ancrées en bas de l'écran. */
export function ChatDock({ mesh, chat }: { mesh: Mesh; chat: ChatState }) {
  const seen = useSeen(mesh);
  if (chat.open.length === 0) return null;
  return (
    <div className="chat-dock">
      {chat.open.map((userId) => {
        const user = seen.find((candidate) => candidate.userId === userId);
        return (
          <ChatWindow
            key={userId}
            name={displayName(userId, user?.profile ?? {})}
            online={user?.online ?? false}
            lines={chat.threads[userId] ?? []}
            unread={chat.unread[userId] ?? 0}
            wantsFocus={chat.focusRequest === userId}
            onSend={(text) => chat.send(userId, text)}
            onClose={() => chat.close(userId)}
            onFocus={(focused) => chat.focus(focused ? userId : null)}
          />
        );
      })}
    </div>
  );
}

const time = new Intl.DateTimeFormat("fr", { hour: "2-digit", minute: "2-digit" });

function ChatWindow({
  name,
  online,
  lines,
  unread,
  wantsFocus,
  onSend,
  onClose,
  onFocus,
}: {
  name: string;
  online: boolean;
  lines: ChatLine[];
  unread: number;
  wantsFocus: boolean;
  onSend: (text: string) => Promise<void>;
  onClose: () => void;
  onFocus: (focused: boolean) => void;
}) {
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const log = useRef<HTMLOListElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);

  // Le dernier message reste visible.
  const count = lines.length;
  useEffect(() => {
    if (count > 0) log.current?.lastElementChild?.scrollIntoView({ block: "end" });
  }, [count]);
  // Ouverte d'un clic (ou rouverte) : on peut écrire tout de suite.
  useEffect(() => {
    if (wantsFocus) field.current?.focus();
  }, [wantsFocus]);

  const send = async () => {
    const text = draft.trim();
    if (!text) return;
    setError(null);
    try {
      await onSend(text);
      setDraft("");
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void send();
    }
  };

  return (
    <section
      className="chat-window"
      aria-label={`Discussion avec ${name}`}
      onFocus={() => onFocus(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) onFocus(false);
      }}
    >
      <header>
        <span className="presence" data-online={online} aria-hidden="true" />
        <h3>{name}</h3>
        {unread > 0 && <span className="badge">{unread}</span>}
        <button type="button" className="close" onClick={onClose} aria-label="Fermer">
          ×
        </button>
      </header>
      <ol ref={log} className="lines" aria-live="polite">
        {lines.length === 0 && (
          <li className="hint">Les messages vont directement de ton navigateur au sien.</li>
        )}
        {lines.map((line) => (
          <li key={line.id} className={line.mine ? "mine" : "theirs"}>
            <p>{line.text}</p>
            <time dateTime={new Date(line.at).toISOString()}>{time.format(line.at)}</time>
          </li>
        ))}
      </ol>
      {error && (
        <p className="chat-error" role="alert">
          {error}
        </p>
      )}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        <textarea
          ref={field}
          rows={2}
          maxLength={MAX_CHAT_LENGTH}
          value={draft}
          disabled={!online}
          placeholder={online ? "Écris un message…" : `${name} est hors ligne.`}
          aria-label={`Message à ${name}`}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={onKeyDown}
        />
        <button type="submit" disabled={!online || !draft.trim()}>
          Envoyer
        </button>
      </form>
    </section>
  );
}
