import type { SqliteDatabase } from '../db/database.js';
import { utcNow } from '../db/database.js';
import { AssetsRepository } from '../db/repositories/assetsRepository.js';

export type CalendarEntryView = {
  date: string;
  name: string;
  itemIds: string[];
  outfitId: string | null;
  inspirationId: string | null;
  tryOnAssetId: string | null;
  tryOnImageUrl: string | null;
  weather: string;
  updatedAt: string;
};

type CalendarRow = {
  date: string;
  name: string;
  item_ids_json: string;
  outfit_id: string | null;
  inspiration_id: string | null;
  try_on_asset_id: string | null;
  weather: string;
  created_at: string;
  updated_at: string;
};

const UPSERT_FIELDS = new Set([
  'name',
  'itemIds',
  'outfitId',
  'inspirationId',
  'tryOnAssetId',
  'weather',
]);

export class CalendarServiceError extends Error {
  public constructor(
    public readonly code: 'VALIDATION_ERROR' | 'CALENDAR_NOT_FOUND' | 'ASSET_NOT_FOUND' | 'REFERENCE_NOT_FOUND',
    message: string,
  ) {
    super(message);
    this.name = 'CalendarServiceError';
  }
}

function fail(message: string): never {
  throw new CalendarServiceError('VALIDATION_ERROR', message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validateMonth(month: string): string {
  const trimmed = month.trim();
  if (!/^\d{4}-\d{2}$/.test(trimmed)) {
    fail('month must match YYYY-MM');
  }
  const monthNum = Number(trimmed.slice(5, 7));
  if (monthNum < 1 || monthNum > 12) {
    fail('month must be a valid calendar month');
  }
  return trimmed;
}

function validateDate(date: string): string {
  const trimmed = date.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    fail('date must match YYYY-MM-DD');
  }
  const [yStr, mStr, dStr] = trimmed.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  const d = Number(dStr);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() + 1 !== m ||
    dt.getUTCDate() !== d
  ) {
    fail('date must be a valid calendar date');
  }
  return trimmed;
}

function validateString(value: unknown, field: string, min: number, max: number): string {
  if (typeof value !== 'string') fail(`${field} must be a string`);
  const trimmed = value.trim();
  if (trimmed.length < min || trimmed.length > max) {
    fail(`${field} must be ${min}-${max} characters after trimming`);
  }
  return trimmed;
}

function validateItemIds(value: unknown): string[] {
  if (!Array.isArray(value)) fail('itemIds must be an array');
  const seen = new Set<string>();
  const result: string[] = [];
  for (const entry of value) {
    const id = validateString(entry, 'itemId', 1, 200);
    if (!seen.has(id)) {
      seen.add(id);
      result.push(id);
    }
  }
  if (result.length > 32) fail('itemIds must contain at most 32 values');
  return result;
}

function parseItemIds(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

function sameItemSet(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const setA = new Set(a);
  if (setA.size !== b.length) return false;
  return b.every((id) => setA.has(id));
}

export class CalendarService {
  private readonly assets: AssetsRepository;

  public constructor(
    private readonly database: SqliteDatabase,
    private readonly contentBase = '/api/assets',
  ) {
    this.assets = new AssetsRepository(database);
  }

  public listMonth(month?: string): Record<string, CalendarEntryView> {
    const targetMonth = month !== undefined && month.trim() !== ''
      ? validateMonth(month)
      : utcNow().slice(0, 7);

    const rows = this.database
      .prepare('SELECT * FROM calendar_records WHERE date LIKE ? ORDER BY date ASC')
      .all(`${targetMonth}-%`) as CalendarRow[];

    const result: Record<string, CalendarEntryView> = {};
    for (const row of rows) {
      result[row.date] = this.toView(row);
    }
    return result;
  }

  public upsert(rawDate: string, input: unknown): CalendarEntryView {
    const date = validateDate(rawDate);
    if (!isRecord(input)) fail('request body must be an object');
    for (const key of Object.keys(input)) {
      if (!UPSERT_FIELDS.has(key)) fail(`unknown field: ${key}`);
    }

    const name = validateString(input.name, 'name', 1, 120);
    if (!('itemIds' in input)) fail('itemIds is required');
    const itemIds = validateItemIds(input.itemIds);

    const outfitId =
      input.outfitId !== undefined && input.outfitId !== null
        ? validateString(input.outfitId, 'outfitId', 1, 200)
        : null;
    if (outfitId) {
      const exists = this.database
        .prepare('SELECT 1 FROM outfits WHERE id = ? AND deleted_at IS NULL')
        .get(outfitId);
      if (!exists) {
        throw new CalendarServiceError('REFERENCE_NOT_FOUND', 'Referenced outfit was not found');
      }
    }

    const inspirationId =
      input.inspirationId !== undefined && input.inspirationId !== null
        ? validateString(input.inspirationId, 'inspirationId', 1, 200)
        : null;
    if (inspirationId) {
      const exists = this.database
        .prepare('SELECT 1 FROM inspirations WHERE id = ?')
        .get(inspirationId);
      if (!exists) {
        throw new CalendarServiceError('REFERENCE_NOT_FOUND', 'Referenced inspiration was not found');
      }
    }

    const tryOnAssetId =
      input.tryOnAssetId !== undefined && input.tryOnAssetId !== null
        ? validateString(input.tryOnAssetId, 'tryOnAssetId', 1, 200)
        : null;
    if (tryOnAssetId && !this.assets.findById(tryOnAssetId)) {
      throw new CalendarServiceError('ASSET_NOT_FOUND', 'Referenced try-on asset was not found');
    }

    const weather =
      input.weather !== undefined && input.weather !== null
        ? validateString(input.weather, 'weather', 0, 80)
        : '';

    const now = utcNow();
    const itemIdsJson = JSON.stringify(itemIds);

    this.database.transaction(() => {
      const existing = this.database
        .prepare('SELECT * FROM calendar_records WHERE date = ?')
        .get(date) as CalendarRow | undefined;

      const prevItemIds = existing ? parseItemIds(existing.item_ids_json) : [];
      const outfitChanged = existing ? existing.outfit_id !== outfitId : true;
      const itemsChanged = existing ? !sameItemSet(prevItemIds, itemIds) : true;
      const shouldIncrementWear = !existing || outfitChanged || itemsChanged;

      this.database
        .prepare(
          `INSERT INTO calendar_records (
             date, name, item_ids_json, outfit_id, inspiration_id, try_on_asset_id, weather, created_at, updated_at
           ) VALUES (
             @date, @name, @itemIdsJson, @outfitId, @inspirationId, @tryOnAssetId, @weather, @now, @now
           )
           ON CONFLICT(date) DO UPDATE SET
             name = excluded.name,
             item_ids_json = excluded.item_ids_json,
             outfit_id = excluded.outfit_id,
             inspiration_id = excluded.inspiration_id,
             try_on_asset_id = excluded.try_on_asset_id,
             weather = excluded.weather,
             updated_at = excluded.updated_at`,
        )
        .run({
          date,
          name,
          itemIdsJson,
          outfitId,
          inspirationId,
          tryOnAssetId,
          weather,
          now,
        });

      if (shouldIncrementWear) {
        const updateItemStmt = this.database.prepare(
          "UPDATE wardrobe_items SET wear_count = wear_count + 1, last_worn_at = ? WHERE id = ? AND status <> 'archived'",
        );
        for (const itemId of itemIds) {
          updateItemStmt.run(now, itemId);
        }
        if (outfitId) {
          this.database
            .prepare(
              'UPDATE outfits SET wear_count = wear_count + 1, last_worn_date = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL',
            )
            .run(date, now, outfitId);
        }
      }
    })();

    const saved = this.database
      .prepare('SELECT * FROM calendar_records WHERE date = ?')
      .get(date) as CalendarRow;
    return this.toView(saved);
  }

  public remove(rawDate: string): void {
    const date = validateDate(rawDate);
    const result = this.database.prepare('DELETE FROM calendar_records WHERE date = ?').run(date);
    if (result.changes === 0) {
      throw new CalendarServiceError('CALENDAR_NOT_FOUND', 'Calendar record was not found');
    }
  }

  private toView(row: CalendarRow): CalendarEntryView {
    return {
      date: row.date,
      name: row.name,
      itemIds: parseItemIds(row.item_ids_json),
      outfitId: row.outfit_id,
      inspirationId: row.inspiration_id,
      tryOnAssetId: row.try_on_asset_id,
      tryOnImageUrl: row.try_on_asset_id
        ? `${this.contentBase}/${encodeURIComponent(row.try_on_asset_id)}/content`
        : null,
      weather: row.weather,
      updatedAt: row.updated_at,
    };
  }
}
