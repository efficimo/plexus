import type { BeaconEntry, BeaconProvider } from "./BeaconProvider.js";

export interface HttpBeaconOptions {
  url: string;
}

export class HttpBeacon implements BeaconProvider {
  private readonly baseUrl: string;

  constructor(options: HttpBeaconOptions) {
    this.baseUrl = options.url.replace(/\/$/, "");
  }

  async publish(entry: BeaconEntry): Promise<void> {
    await this.post("/publish", entry);
  }

  async withdraw(nodeId: string): Promise<void> {
    await this.post("/withdraw", { nodeId });
  }

  async list(): Promise<BeaconEntry[]> {
    const res = await fetch(`${this.baseUrl}/list`);
    return res.json() as Promise<BeaconEntry[]>;
  }

  async reply(targetNodeId: string, sdpAnswer: string): Promise<void> {
    await this.post("/reply", { targetNodeId, sdpAnswer });
  }

  async readReplies(nodeId: string): Promise<string[]> {
    const res = await fetch(`${this.baseUrl}/replies/${nodeId}`);
    return res.json() as Promise<string[]>;
  }

  async clearReplies(nodeId: string): Promise<void> {
    await fetch(`${this.baseUrl}/replies/${nodeId}`, { method: "DELETE" });
  }

  private async post(path: string, body: unknown): Promise<void> {
    await fetch(`${this.baseUrl}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  }
}
