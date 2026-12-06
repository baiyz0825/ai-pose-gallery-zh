import { randomUUID } from 'node:crypto';
import type { SqliteDatabase } from '../db/database.js';
import { utcNow } from '../db/database.js';

export type WardrobeCategoryView = {
  id: string;
  name: string;
  legacyKey: string | null;
  sortOrder: number;
  isBuiltin: boolean;
  itemCount: number;
};

type CategoryRow = {
  id: string;
  name: string;
  legacy_key: string | null;
  sort_order: number;
  is_builtin: number;
  created_at: string;
  item_count?: number;
};

export type CategoryRepositoryErrorCode =
  | 'VALIDATION_ERROR'
  | 'CATEGORY_EXISTS'
  | 'CATEGORY_NOT_FOUND'
  | 'BUILTIN_CATEGORY'
  | 'CATEGORY_IN_USE';

export class CategoryRepositoryError extends Error {
  public constructor(public readonly code: CategoryRepositoryErrorCode, message: string) {
    super(message);
    this.name = 'CategoryRepositoryError';
  }
}

function toView(row: CategoryRow): WardrobeCategoryView {
  return {
    id: row.id,
    name: row.name,
    legacyKey: row.legacy_key,
    sortOrder: row.sort_order,
    isBuiltin: row.is_builtin === 1,
    itemCount: row.item_count ?? 0,
  };
}

export class CategoryRepository {
  public constructor(private readonly database: SqliteDatabase) {}

  public list(): WardrobeCategoryView[] {
    const rows = this.database
      .prepare(
        `SELECT
           c.id,
           c.name,
           c.legacy_key,
           c.sort_order,
           c.is_builtin,
           c.created_at,
           (
             SELECT COUNT(*)
             FROM wardrobe_items wi
             JOIN wardrobe_item_versions wiv
               ON wiv.wardrobe_item_id = wi.id
              AND wiv.version = (SELECT MAX(v2.version) FROM wardrobe_item_versions v2 WHERE v2.wardrobe_item_id = wi.id)
             WHERE wi.status <> 'archived'
               AND (
                 json_extract(wiv.snapshot_json, '$.category') = c.name
                 OR (c.legacy_key IS NOT NULL AND json_extract(wiv.snapshot_json, '$.category') = c.legacy_key)
               )
           ) AS item_count
         FROM wardrobe_categories c
         ORDER BY c.sort_order ASC, c.created_at ASC`,
      )
      .all() as CategoryRow[];
    return rows.map(toView);
  }

  public findById(id: string): WardrobeCategoryView | undefined {
    const row = this.database
      .prepare(
        `SELECT
           c.id,
           c.name,
           c.legacy_key,
           c.sort_order,
           c.is_builtin,
           c.created_at,
           (
             SELECT COUNT(*)
             FROM wardrobe_items wi
             JOIN wardrobe_item_versions wiv
               ON wiv.wardrobe_item_id = wi.id
              AND wiv.version = (SELECT MAX(v2.version) FROM wardrobe_item_versions v2 WHERE v2.wardrobe_item_id = wi.id)
             WHERE wi.status <> 'archived'
               AND (
                 json_extract(wiv.snapshot_json, '$.category') = c.name
                 OR (c.legacy_key IS NOT NULL AND json_extract(wiv.snapshot_json, '$.category') = c.legacy_key)
               )
           ) AS item_count
         FROM wardrobe_categories c
         WHERE c.id = ?`,
      )
      .get(id) as CategoryRow | undefined;
    return row ? toView(row) : undefined;
  }

  public findByNameOrLegacyKey(value: string): WardrobeCategoryView | undefined {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    const row = this.database
      .prepare(
        `SELECT id, name, legacy_key, sort_order, is_builtin, created_at
         FROM wardrobe_categories
         WHERE name = ? OR legacy_key = ?`,
      )
      .get(trimmed, trimmed) as CategoryRow | undefined;
    return row ? toView(row) : undefined;
  }

  public listAcceptedValues(): Set<string> {
    const rows = this.database
      .prepare('SELECT name, legacy_key FROM wardrobe_categories')
      .all() as Array<{ name: string; legacy_key: string | null }>;
    const values = new Set<string>();
    for (const row of rows) {
      values.add(row.name);
      if (row.legacy_key) values.add(row.legacy_key);
    }
    return values;
  }

  public create(rawName: unknown): WardrobeCategoryView {
    if (typeof rawName !== 'string') {
      throw new CategoryRepositoryError('VALIDATION_ERROR', 'name must be a string');
    }
    const name = rawName.trim();
    if (name.length < 1 || name.length > 32 || /[\u0000-\u001f\u007f/\\]/.test(name)) {
      throw new CategoryRepositoryError('VALIDATION_ERROR', 'name must be 1-32 characters without control characters or slashes');
    }
    const existing = this.findByNameOrLegacyKey(name);
    if (existing) {
      throw new CategoryRepositoryError('CATEGORY_EXISTS', `Category "${name}" already exists`);
    }
    const nextOrderRow = this.database
      .prepare('SELECT COALESCE(MAX(sort_order), 100) + 10 AS next_order FROM wardrobe_categories WHERE sort_order < 999')
      .get() as { next_order: number };
    const sortOrder = nextOrderRow.next_order >= 999 ? 990 : nextOrderRow.next_order;
    const id = `cat-custom-${randomUUID().slice(0, 8)}`;
    const createdAt = utcNow();
    try {
      this.database
        .prepare(
          `INSERT INTO wardrobe_categories (id, name, legacy_key, sort_order, is_builtin, created_at)
           VALUES (?, ?, NULL, ?, 0, ?)`,
        )
        .run(id, name, sortOrder, createdAt);
    } catch (error) {
      if (error instanceof Error && /UNIQUE constraint failed/i.test(error.message)) {
        throw new CategoryRepositoryError('CATEGORY_EXISTS', `Category "${name}" already exists`);
      }
      throw error;
    }
    return this.findById(id) as WardrobeCategoryView;
  }

  public delete(id: string): void {
    const existing = this.findById(id);
    if (!existing) {
      throw new CategoryRepositoryError('CATEGORY_NOT_FOUND', 'Category was not found');
    }
    if (existing.isBuiltin) {
      throw new CategoryRepositoryError('BUILTIN_CATEGORY', 'Built-in categories cannot be deleted');
    }
    const inUse = this.database
      .prepare(
        `SELECT 1
         FROM wardrobe_items wi
         JOIN wardrobe_item_versions wiv
           ON wiv.wardrobe_item_id = wi.id
          AND wiv.version = (SELECT MAX(v2.version) FROM wardrobe_item_versions v2 WHERE v2.wardrobe_item_id = wi.id)
         WHERE json_extract(wiv.snapshot_json, '$.category') = ?
            OR (? IS NOT NULL AND json_extract(wiv.snapshot_json, '$.category') = ?)
         LIMIT 1`,
      )
      .get(existing.name, existing.legacyKey, existing.legacyKey);
    if (inUse) {
      throw new CategoryRepositoryError('CATEGORY_IN_USE', 'Category is still in use by wardrobe items');
    }
    this.database.prepare('DELETE FROM wardrobe_categories WHERE id = ?').run(id);
  }
}
