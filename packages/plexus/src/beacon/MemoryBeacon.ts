import type { BeaconEntry, BeaconProvider } from "./BeaconProvider.js";

export class MemoryBeacon implements BeaconProvider {
  private readonly entries = new Map<string, BeaconEntry>();
  private readonly replies = new Map<string, string[]>();

  async publish(entry: BeaconEntry): Promise<void> {
    this.entries.set(entry.nodeId, entry);
  }

  async withdraw(nodeId: string): Promise<void> {
    this.entries.delete(nodeId);
  }

  async list(): Promise<BeaconEntry[]> {
    return Array.from(this.entries.values());
  }

  async reply(targetNodeId: string, sdpAnswer: string): Promise<void> {
    const existing = this.replies.get(targetNodeId) ?? [];
    this.replies.set(targetNodeId, [...existing, sdpAnswer]);
  }

  async readReplies(nodeId: string): Promise<string[]> {
    return this.replies.get(nodeId) ?? [];
  }

  async clearReplies(nodeId: string): Promise<void> {
    this.replies.delete(nodeId);
  }
}
