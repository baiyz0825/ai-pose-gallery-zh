export type PendingDispatch = {
  taskId: string;
  dispatch: () => Promise<void>;
};

export class ComfySerialQueue {
  private activeTaskId: string | null = null;
  private exclusiveRunning = false;
  private readonly waiters: Array<() => void> = [];
  private readonly pendingDispatches: PendingDispatch[] = [];
  private readonly dispatchingTaskIds = new Set<string>();
  private activeTimer: ReturnType<typeof setTimeout> | undefined;

  public constructor(private readonly activeTimeoutMs = 10 * 60_000) {}

  public isIdle(): boolean {
    return (
      this.activeTaskId === null &&
      !this.exclusiveRunning &&
      this.pendingDispatches.length === 0 &&
      this.dispatchingTaskIds.size === 0 &&
      this.waiters.length === 0
    );
  }

  public getActiveTaskId(): string | null {
    return this.activeTaskId;
  }

  public getPendingCount(): number {
    return this.pendingDispatches.length;
  }

  public isQueuedForDispatch(taskId: string): boolean {
    return this.pendingDispatches.some((entry) => entry.taskId === taskId);
  }

  public isDispatching(taskId: string): boolean {
    return this.dispatchingTaskIds.has(taskId);
  }

  public markDispatchFinished(taskId: string): void {
    this.dispatchingTaskIds.delete(taskId);
  }

  public tryAcquireTask(taskId: string): boolean {
    if (this.activeTaskId !== null || this.exclusiveRunning || this.waiters.length > 0 || this.pendingDispatches.length > 0) {
      return false;
    }
    this.setActiveTask(taskId);
    return true;
  }

  public enqueueTaskDispatch(taskId: string, dispatch: () => Promise<void>): void {
    if (this.activeTaskId === taskId) return;
    if (this.pendingDispatches.some((entry) => entry.taskId === taskId)) return;
    this.pendingDispatches.push({ taskId, dispatch });
    this.drainNext();
  }

  public removePendingTask(taskId: string): boolean {
    const index = this.pendingDispatches.findIndex((entry) => entry.taskId === taskId);
    if (index === -1) return false;
    this.pendingDispatches.splice(index, 1);
    return true;
  }

  public releaseTask(taskId: string): void {
    this.removePendingTask(taskId);
    this.dispatchingTaskIds.delete(taskId);
    if (this.activeTaskId === taskId) {
      this.clearActiveTimer();
      this.activeTaskId = null;
      this.drainNext();
    }
  }

  public async runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    if (this.activeTaskId !== null || this.exclusiveRunning || this.waiters.length > 0) {
      await new Promise<void>((resolve) => {
        this.waiters.push(resolve);
      });
    } else {
      this.exclusiveRunning = true;
    }
    try {
      return await fn();
    } finally {
      this.exclusiveRunning = false;
      this.drainNext();
    }
  }

  private setActiveTask(taskId: string): void {
    this.clearActiveTimer();
    this.activeTaskId = taskId;
    if (Number.isFinite(this.activeTimeoutMs) && this.activeTimeoutMs > 0) {
      this.activeTimer = setTimeout(() => {
        if (this.activeTaskId === taskId) {
          this.activeTaskId = null;
          this.activeTimer = undefined;
          this.drainNext();
        }
      }, this.activeTimeoutMs);
      this.activeTimer.unref?.();
    }
  }

  private clearActiveTimer(): void {
    if (this.activeTimer) {
      clearTimeout(this.activeTimer);
      this.activeTimer = undefined;
    }
  }

  private drainNext(): void {
    if (this.activeTaskId !== null || this.exclusiveRunning) return;
    const nextWaiter = this.waiters.shift();
    if (nextWaiter) {
      this.exclusiveRunning = true;
      nextWaiter();
      return;
    }
    const nextTask = this.pendingDispatches.shift();
    if (nextTask) {
      this.setActiveTask(nextTask.taskId);
      this.dispatchingTaskIds.add(nextTask.taskId);
      void nextTask.dispatch().catch(() => {
        this.releaseTask(nextTask.taskId);
      });
    }
  }
}
