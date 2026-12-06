import type { SqliteDatabase } from '../db/database.js';
import { getIsoWeekKey } from '../render/renderService.js';
import { SettingsService } from '../settings/settingsService.js';

export type CreditLedgerEntryView = {
  id: string;
  weekKey: string;
  delta: number;
  reason: string;
  taskId: string | null;
  createdAt: string;
};

export type CreditsOverviewView = {
  weekKey: string;
  weeklyBudget: number;
  usedCredits: number;
  remainingCredits: number;
  recentLedger: CreditLedgerEntryView[];
};

type LedgerRow = {
  id: string;
  week_key: string;
  delta: number;
  reason: string;
  task_id: string | null;
  created_at: string;
};

export class CreditsService {
  private readonly settings: SettingsService;

  public constructor(private readonly database: SqliteDatabase) {
    this.settings = new SettingsService(database);
  }

  public getOverview(weekKey = getIsoWeekKey()): CreditsOverviewView {
    const weeklyBudget = this.settings.get().weeklyBudget;
    const sumRow = this.database
      .prepare('SELECT COALESCE(SUM(delta), 0) AS net_delta FROM credit_ledger WHERE week_key = ?')
      .get(weekKey) as { net_delta: number };

    const usedCredits = Math.max(0, -sumRow.net_delta);
    const remainingCredits = Math.max(0, weeklyBudget - usedCredits);

    const rows = this.database
      .prepare(
        `SELECT id, week_key, delta, reason, task_id, created_at
         FROM credit_ledger
         WHERE week_key = ?
         ORDER BY created_at DESC, rowid DESC
         LIMIT 20`,
      )
      .all(weekKey) as LedgerRow[];

    return {
      weekKey,
      weeklyBudget,
      usedCredits,
      remainingCredits,
      recentLedger: rows.map((row) => ({
        id: row.id,
        weekKey: row.week_key,
        delta: row.delta,
        reason: row.reason,
        taskId: row.task_id,
        createdAt: row.created_at,
      })),
    };
  }
}
