import type { DirectNodeState } from "../types.js";

export interface ConnectionOptions {
  nodeId: string;
  iceServers: RTCIceServer[];
}

export class Connection {
  readonly nodeId: string;
  state: DirectNodeState = "connecting";
  failCount = 0;
  nextRetry?: number;
  retryDelay?: number;
  stabilizedAt?: number;
  channel?: RTCDataChannel;
  private pc?: RTCPeerConnection;

  constructor(options: ConnectionOptions) {
    this.nodeId = options.nodeId;
    // TODO: créer RTCPeerConnection avec iceServers
    // TODO: ouvrir DataChannel, écouter onopen/onclose/onmessage
  }

  send(data: string): void {
    // TODO: envoyer via DataChannel, incrémenter failCount sur erreur
    throw new Error("TODO: implement Connection.send");
  }

  close(): void {
    // TODO: fermer proprement DataChannel + RTCPeerConnection
    throw new Error("TODO: implement Connection.close");
  }

  // TODO: createOffer — générer SDP offer pour l'initiateur
  // TODO: createAnswer — générer SDP answer pour le répondant
  // TODO: setRemoteDescription — appliquer le SDP reçu
}
