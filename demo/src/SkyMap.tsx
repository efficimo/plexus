import { useObservableValue } from "@efficimo/constellation";
import type { Mesh, NodeEntry } from "@efficimo/plexus";

const WIDTH = 640;
const HEIGHT = 440;
const CX = WIDTH / 2;
const CY = HEIGHT / 2;
/** Orbite des pairs directs, puis des nœuds joints par relais. */
const INNER = 120;
const OUTER = 195;

interface Star {
  entry: NodeEntry;
  x: number;
  y: number;
  angle: number;
}

const nameOf = (entry: Pick<NodeEntry, "metadata" | "userId">) => {
  const name = entry.metadata.name;
  return typeof name === "string" && name ? name : entry.userId.slice(0, 6);
};

const relayName = (relay: Star | undefined) => (relay ? nameOf(relay.entry) : "un relais");

/**
 * Le maillage vu d'ici, comme une carte du ciel : ce nœud au centre, ses pairs directs sur la
 * première orbite, les nœuds joints par relais sur la seconde, reliés à leur relais.
 */
export function SkyMap({ mesh, myName }: { mesh: Mesh; myName: string }) {
  const nodes = useObservableValue(mesh.port.nodes);
  const entries = Object.values(nodes).sort((a, b) => a.nodeId.localeCompare(b.nodeId));
  const direct = entries.filter((entry) => entry.distance <= 1);
  const routed = entries.filter((entry) => entry.distance > 1);

  const stars = new Map<string, Star>();
  direct.forEach((entry, index) => {
    // Un quart de tour de décalage : le premier pair n'est pas collé à l'étiquette du centre.
    const angle = (index / Math.max(direct.length, 1)) * 2 * Math.PI - Math.PI / 3;
    stars.set(entry.nodeId, {
      entry,
      angle,
      x: CX + INNER * Math.cos(angle),
      y: CY + INNER * Math.sin(angle),
    });
  });
  // Les nœuds d'un même relais s'écartent autour de lui, sur l'orbite extérieure.
  const byRelay = new Map<string, NodeEntry[]>();
  for (const entry of routed) {
    const key = entry.via ?? "";
    byRelay.set(key, [...(byRelay.get(key) ?? []), entry]);
  }
  for (const [relay, group] of byRelay) {
    const base = stars.get(relay)?.angle ?? 0;
    group.forEach((entry, index) => {
      const angle = base + (index - (group.length - 1) / 2) * 0.42;
      stars.set(entry.nodeId, {
        entry,
        angle,
        x: CX + OUTER * Math.cos(angle),
        y: CY + OUTER * Math.sin(angle),
      });
    });
  }

  const alone = entries.length === 0;
  const summary = alone
    ? "Toi seul sur la carte."
    : `Toi et ${entries.length} nœud${entries.length > 1 ? "s" : ""} : ${direct.length} relié${direct.length > 1 ? "s" : ""} directement, ${routed.length} par relais.`;

  return (
    <figure className="sky">
      <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label={summary}>
        <g className="graticule">
          {[60, INNER, OUTER].map((r) => (
            <circle key={r} cx={CX} cy={CY} r={r} />
          ))}
          {Array.from({ length: 12 }, (_, index) => {
            const angle = (index / 12) * 2 * Math.PI;
            return (
              <line
                key={angle}
                x1={CX + 30 * Math.cos(angle)}
                y1={CY + 30 * Math.sin(angle)}
                x2={CX + 215 * Math.cos(angle)}
                y2={CY + 215 * Math.sin(angle)}
              />
            );
          })}
        </g>
        <g className="links">
          {[...stars.values()].map(({ entry, x, y }) => {
            const from = entry.distance > 1 && entry.via ? stars.get(entry.via) : { x: CX, y: CY };
            if (!from) return null;
            return (
              <line
                key={entry.nodeId}
                className={entry.distance > 1 ? "relayed" : entry.state}
                x1={from.x}
                y1={from.y}
                x2={x}
                y2={y}
              />
            );
          })}
        </g>
        {[...stars.values()].map(({ entry, x, y }) => (
          <g key={entry.nodeId} className={`star ${entry.state}`}>
            <title>
              {nameOf(entry)} :{" "}
              {entry.distance > 1
                ? `joint par ${relayName(stars.get(entry.via ?? ""))}`
                : entry.state === "connecting"
                  ? "connexion en cours"
                  : "lien direct"}
            </title>
            <circle className="halo" cx={x} cy={y} r={entry.distance > 1 ? 9 : 13} />
            <circle cx={x} cy={y} r={entry.distance > 1 ? 4 : 6} />
            <text x={x} y={y + (y < CY ? -18 : 26)} textAnchor="middle">
              {nameOf(entry)}
            </text>
          </g>
        ))}
        <g className="star me">
          <circle className="halo" cx={CX} cy={CY} r={20} />
          <circle cx={CX} cy={CY} r={9} />
          <text x={CX} y={CY + 36} textAnchor="middle">
            {myName}
          </text>
        </g>
      </svg>
      <figcaption>
        {alone ? "Tu es seul sur la carte. Invite quelqu'un pour tracer le premier lien." : summary}
      </figcaption>
    </figure>
  );
}
