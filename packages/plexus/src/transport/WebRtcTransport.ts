import { DeferredPromise } from "@efficimo/deferred-promise";
import { Observable } from "@efficimo/observable";
import type { PeerLink, PeerTransport, PendingAnswer, PendingOffer } from "./PeerTransport.js";

export interface WebRtcTransportOptions {
  iceServers?: RTCIceServer[];
  /** Constructeur à utiliser (défaut : `globalThis.RTCPeerConnection`) — ex. polyfill Node. */
  RTCPeerConnection?: typeof RTCPeerConnection;
  /** Durée max de collecte des candidats ICE avant d'envoyer la description. */
  iceGatheringTimeoutMs?: number;
}

const DEFAULT_ICE_SERVERS: RTCIceServer[] = [{ urls: "stun:stun.l.google.com:19302" }];

class WebRtcLink implements PeerLink {
  readonly onMessage = new Observable<string>();
  readonly onClose = new Observable<void>();
  private closed = false;

  constructor(
    readonly remoteId: string | undefined,
    private readonly pc: RTCPeerConnection,
    private readonly channel: RTCDataChannel,
  ) {
    channel.onmessage = (event) => this.onMessage.next(String(event.data));
    channel.onclose = () => this.close();
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "failed" || pc.connectionState === "closed") this.close();
    };
  }

  send(data: string): void {
    if (this.closed || this.channel.readyState !== "open") {
      throw new Error(`Link to ${this.remoteId ?? "unidentified peer"} is not open`);
    }
    this.channel.send(data);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.channel.close();
    this.pc.close();
    this.onClose.next();
  }
}

/** Transport WebRTC : un `RTCPeerConnection` et un DataChannel ordonné par lien, ICE « vanilla ». */
export class WebRtcTransport implements PeerTransport {
  private readonly iceServers: RTCIceServer[];
  private readonly PeerConnection: typeof RTCPeerConnection;
  private readonly iceGatheringTimeoutMs: number;

  constructor(options: WebRtcTransportOptions = {}) {
    const PeerConnection = options.RTCPeerConnection ?? globalThis.RTCPeerConnection;
    if (!PeerConnection) {
      throw new Error("RTCPeerConnection is not available: pass one in WebRtcTransportOptions");
    }
    this.PeerConnection = PeerConnection;
    this.iceServers = options.iceServers ?? DEFAULT_ICE_SERVERS;
    this.iceGatheringTimeoutMs = options.iceGatheringTimeoutMs ?? 5_000;
  }

  async createOffer(): Promise<PendingOffer> {
    const pc = new this.PeerConnection({ iceServers: this.iceServers });
    try {
      const channel = pc.createDataChannel("plexus", { ordered: true });
      await pc.setLocalDescription(await pc.createOffer());
      const sdp = await this.gatheredDescription(pc);
      return {
        sdp,
        complete: async (answerSdp, remoteId) => {
          await pc.setRemoteDescription({ type: "answer", sdp: answerSdp });
          await waitOpen(channel);
          return new WebRtcLink(remoteId, pc, channel);
        },
        cancel: () => pc.close(),
      };
    } catch (error) {
      pc.close();
      throw error;
    }
  }

  async acceptOffer(remoteId: string | undefined, offerSdp: string): Promise<PendingAnswer> {
    const pc = new this.PeerConnection({ iceServers: this.iceServers });
    try {
      const incoming = new Promise<RTCDataChannel>((resolve) => {
        pc.ondatachannel = (event) => resolve(event.channel);
      });
      await pc.setRemoteDescription({ type: "offer", sdp: offerSdp });
      await pc.setLocalDescription(await pc.createAnswer());
      const sdp = await this.gatheredDescription(pc);
      const cancelled = new DeferredPromise<never>();
      const link = Promise.race([incoming.then(waitOpen), cancelled]).then(
        (channel) => new WebRtcLink(remoteId, pc, channel),
      );
      link.catch(() => pc.close());
      return {
        sdp,
        link,
        cancel: () => cancelled.reject(new Error("Answer cancelled")),
      };
    } catch (error) {
      pc.close();
      throw error;
    }
  }

  /** Attend la fin de la collecte ICE (ou le timeout) pour envoyer une description complète. */
  private async gatheredDescription(pc: RTCPeerConnection): Promise<string> {
    if (pc.iceGatheringState !== "complete") {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, this.iceGatheringTimeoutMs);
        pc.addEventListener("icegatheringstatechange", () => {
          if (pc.iceGatheringState === "complete") {
            clearTimeout(timer);
            resolve();
          }
        });
      });
    }
    const sdp = pc.localDescription?.sdp;
    if (!sdp) throw new Error("No local description");
    return sdp;
  }
}

function waitOpen(channel: RTCDataChannel): Promise<RTCDataChannel> {
  if (channel.readyState === "open") return Promise.resolve(channel);
  return new Promise((resolve, reject) => {
    channel.addEventListener("open", () => resolve(channel), { once: true });
    channel.addEventListener("close", () => reject(new Error("DataChannel closed")), {
      once: true,
    });
  });
}
