import { useState } from "react";

/** Un lien à transmettre : le copier, ou le partager par le menu du système quand il existe. */
export function ShareLink({ url, title }: { url: string; title: string }) {
  const [copied, setCopied] = useState(false);
  const canShare = typeof navigator.share === "function";

  const copy = async () => {
    await navigator.clipboard.writeText(url);
    setCopied(true);
    setTimeout(() => setCopied(false), 2_000);
  };

  return (
    <div className="share">
      <input readOnly value={url} aria-label="Lien" onFocus={(event) => event.target.select()} />
      <button type="button" onClick={() => void copy().catch(() => setCopied(false))}>
        {copied ? "Copié" : "Copier le lien"}
      </button>
      {canShare && (
        <button
          type="button"
          className="secondary"
          onClick={() => void navigator.share({ title, url }).catch(() => {})}
        >
          Partager…
        </button>
      )}
    </div>
  );
}
