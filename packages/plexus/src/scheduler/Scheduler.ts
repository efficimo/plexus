type Task = () => Promise<void> | void;

interface TaskState {
  name: string;
  intervalMs: number;
  run: Task;
  running: boolean;
  rerun: boolean;
  timer?: ReturnType<typeof setTimeout>;
}

/**
 * Tâches périodiques indépendantes. Chaque tâche :
 * - s'exécute dès `start()`, puis `intervalMs` après la fin de son exécution précédente
 *   (pas d'accumulation après une mise en veille, contrairement à `setInterval`) ;
 * - ne s'exécute jamais deux fois en parallèle ;
 * - remonte ses erreurs à `onError` sans arrêter la boucle.
 */
export class Scheduler {
  private readonly tasks = new Map<string, TaskState>();
  private running = false;

  constructor(private readonly onError: (task: string, error: unknown) => void) {}

  every(name: string, intervalMs: number, run: Task): this {
    this.tasks.set(name, { name, intervalMs, run, running: false, rerun: false });
    return this;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    for (const task of this.tasks.values()) void this.execute(task);
  }

  stop(): void {
    this.running = false;
    for (const task of this.tasks.values()) {
      clearTimeout(task.timer);
      task.timer = undefined;
      task.rerun = false;
    }
  }

  /** Exécute une tâche tout de suite ; si elle tourne déjà, la relance dès qu'elle a fini. */
  runNow(name: string): void {
    const task = this.tasks.get(name);
    if (!task || !this.running) return;
    if (task.running) {
      task.rerun = true;
      return;
    }
    clearTimeout(task.timer);
    void this.execute(task);
  }

  private async execute(task: TaskState): Promise<void> {
    task.running = true;
    task.timer = undefined;
    try {
      await task.run();
    } catch (error) {
      this.onError(task.name, error);
    } finally {
      task.running = false;
    }
    if (!this.running) return;
    if (task.rerun) {
      task.rerun = false;
      void this.execute(task);
      return;
    }
    task.timer = setTimeout(() => void this.execute(task), task.intervalMs);
  }
}
