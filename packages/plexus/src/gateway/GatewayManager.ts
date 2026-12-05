export type TabRole = "gateway" | "satellite" | "pending";

export class GatewayManager {
  private role: TabRole = "pending";
  private readonly tabId: string;
  private readonly channel: BroadcastChannel;

  constructor(channelName = "plexus-mesh") {
    this.tabId = crypto.randomUUID();
    this.channel = new BroadcastChannel(channelName);
    // TODO: écouter les messages du BroadcastChannel
    // TODO: diffuser ANNOUNCE { tabId, timestamp } à l'ouverture
  }

  getRole(): TabRole {
    return this.role;
  }

  // TODO: elect — déterminer Gateway par timestamp le plus ancien (tie-break : tabId lexicographique)
  // TODO: startHeartbeat — diffuser GATEWAY_HEARTBEAT toutes les gatewayHeartbeat ms (Gateway seulement)
  // TODO: watchHeartbeat — surveiller l'absence de heartbeat > gatewayTimeout ms (Satellite)
  // TODO: handover(snapshot) — passation propre : diffuser GATEWAY_CLOSING + routingTableSnapshot
  // TODO: preventiveHandover — passation préventive sur visibilitychange=hidden (GatewayHealthMonitor)
  // TODO: restoreFromSnapshot — au redémarrage, charger le snapshot localStorage pour pré-alimenter la table
  // TODO: destroy — fermer le BroadcastChannel
}
