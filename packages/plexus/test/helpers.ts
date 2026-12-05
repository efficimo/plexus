import { MemoryBeacon } from "../src/beacon/MemoryBeacon.js";
import { Plexus } from "../src/Plexus.js";
import { MemoryNetwork, MemoryTransport } from "../src/transport/MemoryTransport.js";
import type { PlexusConfig } from "../src/types.js";

export async function waitFor(
  predicate: () => boolean,
  { timeoutMs = 3_000, label = "condition" } = {},
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

export function connectedIds(node: Plexus): string[] {
  return Object.values(node.nodes.getValue())
    .filter((entry) => entry.state === "connected")
    .map((entry) => entry.nodeId)
    .sort();
}

/** Simule un onglet tué : plus aucune tâche périodique, pas de leave(), liens laissés ouverts. */
export function crash(node: Plexus): void {
  (node as unknown as { scheduler: { stop(): void } }).scheduler.stop();
}

/** Un lobby et un réseau en mémoire partagés, et des nœuds aux intervalles courts. */
export function memoryMesh(overrides: Partial<PlexusConfig> = {}) {
  const beacon = new MemoryBeacon();
  const network = new MemoryNetwork();
  const nodes: Plexus[] = [];
  return {
    beacon,
    network,
    nodes,
    create(nodeId: string, extra: Partial<PlexusConfig> = {}): Plexus {
      const node = new Plexus({
        identity: { nodeId, userId: `user-${nodeId}` },
        beacon,
        transport: new MemoryTransport(network, nodeId),
        announceIntervalMs: 50,
        discoveryIntervalMs: 20,
        signalPollIntervalMs: 10,
        connectTimeoutMs: 500,
        retryDelayMs: 100,
        requestTimeoutMs: 500,
        ...overrides,
        ...extra,
      });
      nodes.push(node);
      return node;
    },
    async teardown(): Promise<void> {
      await Promise.all(nodes.map((node) => node.leave()));
    },
  };
}
