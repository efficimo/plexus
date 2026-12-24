import { useEffect, useRef, useState } from "react";

/** Sans caméra accessible (page hors HTTPS, navigateur ancien), le lien reste à coller. */
export const canScan = () => typeof navigator.mediaDevices?.getUserMedia === "function";

/**
 * Lit des QR codes avec la caméra, jusqu'à son retrait de la page. `onText` reçoit chaque code lu,
 * une seule fois tant que le même reste devant la caméra.
 */
export function QrScanner({ onText }: { onText: (text: string) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const latest = useRef(onText);
  latest.current = onText;
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const player = video.current;
    if (!player) return;
    let stopped = false;
    let stop = () => {};
    (async () => {
      // Le lecteur n'est chargé que s'il sert.
      const { frameLoop, QRCamera, QRCanvas } = await import("qr/dom.js");
      if (stopped) return;
      // Un signal signé fait un code dense (une centaine de modules de côté) : il faut une image
      // bien plus fine que l'aperçu affiché.
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "environment", width: { ideal: 1920 }, height: { ideal: 1080 } },
      });
      if (stopped) {
        for (const track of stream.getTracks()) track.stop();
        return;
      }
      const camera = new QRCamera(player, stream);
      const canvas = new QRCanvas();
      let last: string | undefined;
      let reading = false;
      const cancel = frameLoop(() => {
        if (reading) return;
        reading = true;
        camera
          .readFrame(canvas, true)
          .then((text) => {
            if (stopped || typeof text !== "string" || text === last) return;
            last = text;
            latest.current(text);
          })
          // Une image illisible : la suivante le sera peut-être.
          .catch(() => {})
          .finally(() => {
            reading = false;
          });
      });
      stop = () => {
        cancel();
        camera.stop();
      };
    })().catch((err: Error) => {
      if (!stopped) setError(cameraError(err));
    });
    return () => {
      stopped = true;
      stop();
    };
  }, []);

  if (error) {
    return (
      <p className="error" role="alert">
        {error}
      </p>
    );
  }
  return (
    <video ref={video} className="scanner" aria-label="Image de la caméra" muted playsInline />
  );
}

function cameraError({ name }: Error): string {
  if (name === "NotAllowedError") {
    return "La caméra est bloquée pour cette page. Autorise-la dans le navigateur, ou colle le lien.";
  }
  if (name === "NotFoundError") return "Aucune caméra sur cet appareil : colle le lien.";
  return "La caméra ne démarre pas. Une autre application l'utilise peut-être ; sinon, colle le lien.";
}
