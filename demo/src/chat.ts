import { defineChannel, type Mesh } from "@efficimo/plexus";
import { useCallback, useEffect, useRef, useState } from "react";

/** Un message de chat : écrit à tous les nœuds de l'utilisateur, chiffré de bout en bout. */
const Chat = defineChannel<{ text: string }>("demo:chat");

export const MAX_CHAT_LENGTH = 2_000;
/** Fenêtres de chat ouvertes à la fois ; la plus ancienne se ferme au-delà. */
const MAX_OPEN = 3;

export interface ChatLine {
  id: string;
  mine: boolean;
  text: string;
  at: number;
}

export interface ChatState {
  threads: Record<string, ChatLine[]>;
  /** Utilisateurs dont la fenêtre est ouverte, du plus ancien au plus récent. */
  open: string[];
  unread: Record<string, number>;
  /** Fenêtre à qui donner le focus : celle qu'on vient d'ouvrir soi-même. */
  focusRequest: string | null;
  /** Ouvre la discussion et lui donne le focus. */
  openWith(userId: string): void;
  close(userId: string): void;
  /** La fenêtre a le focus : ses messages sont lus. */
  focus(userId: string | null): void;
  send(userId: string, text: string): Promise<void>;
}

export function useChat(mesh: Mesh): ChatState {
  const [threads, setThreads] = useState<Record<string, ChatLine[]>>({});
  const [open, setOpen] = useState<string[]>([]);
  const [unread, setUnread] = useState<Record<string, number>>({});
  const [focusRequest, setFocusRequest] = useState<string | null>(null);
  const focused = useRef<string | null>(null);

  const add = useCallback((userId: string, line: ChatLine) => {
    setThreads((current) => ({ ...current, [userId]: [...(current[userId] ?? []), line] }));
  }, []);

  const show = useCallback((userId: string) => {
    setOpen((current) =>
      current.includes(userId) ? current : [...current, userId].slice(-MAX_OPEN),
    );
  }, []);

  useEffect(() => {
    const subscription = mesh.channel(Chat).subscribe(({ from, body }) => {
      const text = typeof body?.text === "string" ? body.text.slice(0, MAX_CHAT_LENGTH) : "";
      const userId = from.user.userId;
      if (!text.trim() || userId === mesh.me.user.userId) return;
      add(userId, { id: crypto.randomUUID(), mine: false, text, at: Date.now() });
      // Sans voler le focus : on écrit peut-être ailleurs.
      show(userId);
      if (focused.current !== userId) {
        setUnread((current) => ({ ...current, [userId]: (current[userId] ?? 0) + 1 }));
      }
    });
    return () => subscription.unsubscribe();
  }, [mesh, add, show]);

  return {
    threads,
    open,
    unread,
    focusRequest,
    openWith: (userId) => {
      show(userId);
      setFocusRequest(userId);
    },
    close: (userId) => setOpen((current) => current.filter((id) => id !== userId)),
    focus: (userId) => {
      focused.current = userId;
      if (userId) setFocusRequest(null);
      if (userId) setUnread((current) => ({ ...current, [userId]: 0 }));
    },
    send: async (userId, text) => {
      const user = mesh.users.getValue().find((candidate) => candidate.userId === userId);
      if (!user) throw new Error("Cette personne est hors ligne : le message n'est pas parti.");
      await mesh.channel(Chat).send(user, { text: text.slice(0, MAX_CHAT_LENGTH) });
      add(userId, { id: crypto.randomUUID(), mine: true, text, at: Date.now() });
    },
  };
}
