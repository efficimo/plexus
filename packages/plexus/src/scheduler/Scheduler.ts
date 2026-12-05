export interface SchedulerServices {
  routeAuditor: { reconcile(): Promise<void> };
  pendingReconciler: { reconcile(): Promise<void> };
  connectionRecovery: { reconcile(): Promise<void> };
  beaconController: { reconcile(): Promise<void> };
  lobbyObserver: { reconcile(): Promise<void> };
  topologyController: { reconcile(): Promise<void> };
}

export class Scheduler {
  private count = 0;
  private running = false;
  private readonly tickMs: number;

  constructor(
    private readonly services: SchedulerServices,
    tickMs = 15_000,
  ) {
    this.tickMs = tickMs;
  }

  start(): void {
    this.running = true;
    this.schedule();
  }

  stop(): void {
    this.running = false;
  }

  reconcileAll(): void {
    void this.tick(this.count);
  }

  private schedule(): void {
    if (!this.running) return;
    // setTimeout récursif : le prochain tick ne démarre qu'après la fin du courant
    // évite l'accumulation de ticks manqués après une suspension (contrairement à setInterval)
    setTimeout(async () => {
      await this.tick(this.count++);
      this.schedule();
    }, this.tickMs);
  }

  private async tick(count: number): Promise<void> {
    // ordre garanti : RouteAuditor avant PendingReconciler (producteur → consommateur)
    await this.services.routeAuditor.reconcile(); // ×1 → 15s
    await this.services.pendingReconciler.reconcile(); // ×1 → 15s
    if (count % 2 === 0) await this.services.connectionRecovery.reconcile(); // → 30s
    if (count % 4 === 0) await this.services.beaconController.reconcile(); // → 60s
    if (count % 20 === 0) await this.services.lobbyObserver.reconcile(); // → 5min
    if (count % 20 === 0) await this.services.topologyController.reconcile(); // → 5min
  }
}
