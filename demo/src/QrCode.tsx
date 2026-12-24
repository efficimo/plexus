import encodeQR from "qr";
import { useMemo } from "react";

/** Un lien en QR code, à lire avec l'appareil photo d'un autre appareil. */
export function QrCode({ text, label }: { text: string; label: string }) {
  const src = useMemo(() => {
    // Correction d'erreurs minimale : à l'écran le code est net, et des modules moins nombreux donc
    // plus gros se lisent mieux. La marge de 4 modules est celle de la norme.
    const svg = encodeQR(text, "svg", { ecc: "low", border: 4 });
    return `data:image/svg+xml,${encodeURIComponent(svg)}`;
  }, [text]);
  return <img className="qr" src={src} alt={label} />;
}
