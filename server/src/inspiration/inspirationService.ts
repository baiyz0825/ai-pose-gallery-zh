import { randomUUID } from 'node:crypto';
import type { SqliteDatabase } from '../db/database.js';
import { utcNow } from '../db/database.js';
import { AssetsRepository } from '../db/repositories/assetsRepository.js';

export type InspirationView = {
  id: string;
  title: string;
  outfitId: string | null;
  outfitVersionId: string | null;
  resultId: string | null;
  assetId: string;
  assetContentUrl: string;
  scene: string;
  date: string;
  calendarDay: number | null;
  itemIds: string[];
  poseLabel: string;
  portraitLabel: string;
  quality: string;
  seed: string;
  favorite: boolean;
  createdAt: string;
};

export type InspirationListFilter = {
  scene?: string;
  favorite?: boolean;
  q?: string;
};

type InspirationRow = {
  id: string;
  title: string;
  outfit_id: string | null;
  outfit_version_id: string | null;
  result_id: string | null;
  asset_id: string;
  scene: string;
  date: string;
  calendar_day: number | null;
  item_ids_json: string;
  pose_label: string;
  portrait_label: string;
  quality: string;
  seed: string;
  favorite: number;
  created_at: string;
};

const CREATE_FIELDS = new Set([
  'title',
  'assetId',
  'resultId',
  'outfitId',
  'outfitVersionId',
  'scene',
  'date',
  'calendarDay',
  'itemIds',
  'poseLabel',
  'portraitLabel',
  'quality',
  'seed',
  'favorite',
]);

const PATCH_FIELDS = new Set(['title', 'favorite', 'calendarDay', 'scene']);

export class InspirationServiceError extends Error {
  public constructor(
    public readonly code: 'VALIDATION_ERROR' | 'ASSET_NOT_FOUND' | 'INSPIRATION_NOT_FOUND' | 'REFERENCE_NOT_FOUND',
    message: string,
  ) {
    super(message);
    this.name = 'InspirationServiceError';
  }
}

function fail(message: string): never {
  throw new InspirationServiceError('VALIDATION_ERROR', message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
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

export class InspirationService {
  private readonly assets: AssetsRepository;

  public constructor(
    private readonly database: SqliteDatabase,
    private readonly contentBase = '/api/assets',
  ) {
    this.assets = new AssetsRepository(database);
  }

  public list(filter: InspirationListFilter = {}): InspirationView[] {
    const rows = this.database
      .prepare('SELECT * FROM inspirations ORDER BY created_at DESC, id DESC')
      .all() as InspirationRow[];

    let views = rows.map((row) => this.toView(row));

    if (filter.scene && filter.scene.trim() !== '') {
      const needle = filter.scene.trim().toLowerCase();
      views = views.filter((item) => item.scene.toLowerCase().includes(needle));
    }

    if (filter.favorite === true) {
      views = views.filter((item) => item.favorite);
    }

    if (filter.q && filter.q.trim() !== '') {
      const needle = filter.q.trim().toLowerCase();
      views = views.filter((item) =>
        item.title.toLowerCase().includes(needle) ||
        item.scene.toLowerCase().includes(needle) ||
        item.poseLabel.toLowerCase().includes(needle) ||
        item.portraitLabel.toLowerCase().includes(needle) ||
        item.quality.toLowerCase().includes(needle) ||
        item.date.toLowerCase().includes(needle),
      );
    }

    return views;
  }

  public find(id: string): InspirationView | undefined {
    const row = this.database
      .prepare('SELECT * FROM inspirations WHERE id = ?')
      .get(id) as InspirationRow | undefined;
    return row ? this.toView(row) : undefined;
  }

  public create(input: unknown): InspirationView {
    if (!isRecord(input)) fail('request body must be an object');
    for (const key of Object.keys(input)) {
      if (!CREATE_FIELDS.has(key)) fail(`unknown field: ${key}`);
    }

    const title = validateString(input.title, 'title', 1, 120);
    const assetId = validateString(input.assetId, 'assetId', 1, 200);
    if (!this.assets.findById(assetId)) {
      throw new InspirationServiceError('ASSET_NOT_FOUND', 'Referenced asset was not found');
    }

    const outfitId =
      input.outfitId !== undefined && input.outfitId !== null
        ? validateString(input.outfitId, 'outfitId', 1, 200)
        : null;
    if (outfitId) {
      const outfitExists = this.database
        .prepare('SELECT 1 FROM outfits WHERE id = ? AND deleted_at IS NULL')
        .get(outfitId);
      if (!outfitExists) {
        throw new InspirationServiceError('REFERENCE_NOT_FOUND', 'Referenced outfit was not found');
      }
    }

    const outfitVersionId =
      input.outfitVersionId !== undefined && input.outfitVersionId !== null
        ? validateString(input.outfitVersionId, 'outfitVersionId', 1, 200)
        : null;
    if (outfitVersionId) {
      const versionExists = this.database
        .prepare('SELECT 1 FROM outfit_versions WHERE id = ?')
        .get(outfitVersionId);
      if (!versionExists) {
        throw new InspirationServiceError('REFERENCE_NOT_FOUND', 'Referenced outfit version was not found');
      }
    }

    const resultId =
      input.resultId !== undefined && input.resultId !== null
        ? validateString(input.resultId, 'resultId', 1, 200)
        : null;
    if (resultId) {
      const resultExists = this.database
        .prepare('SELECT 1 FROM results WHERE id = ?')
        .get(resultId);
      if (!resultExists) {
        throw new InspirationServiceError('REFERENCE_NOT_FOUND', 'Referenced result was not found');
      }
    }

    const scene = input.scene !== undefined ? validateString(input.scene, 'scene', 1, 40) : '日常通勤';
    const date = input.date !== undefined ? validateString(input.date, 'date', 1, 32) : utcNow().slice(0, 10);

    let calendarDay: number | null = null;
    if (input.calendarDay !== undefined && input.calendarDay !== null) {
      if (!Number.isInteger(input.calendarDay) || (input.calendarDay as number) < 1 || (input.calendarDay as number) > 31) {
        fail('calendarDay must be an integer between 1 and 31');
      }
      calendarDay = input.calendarDay as number;
    }

    const itemIds = input.itemIds !== undefined ? validateItemIds(input.itemIds) : [];
    const poseLabel = input.poseLabel !== undefined ? validateString(input.poseLabel, 'poseLabel', 0, 120) : '';
    const portraitLabel = input.portraitLabel !== undefined ? validateString(input.portraitLabel, 'portraitLabel', 0, 120) : '';
    const quality = input.quality !== undefined ? validateString(input.quality, 'quality', 1, 40) : '标准画质';
    const seed = input.seed !== undefined ? validateString(input.seed, 'seed', 0, 64) : '';
    let favorite = false;
    if (input.favorite !== undefined) {
      if (typeof input.favorite !== 'boolean') fail('favorite must be a boolean');
      favorite = input.favorite;
    }

    const id = randomUUID();
    const createdAt = utcNow();
    this.database
      .prepare(
        `INSERT INTO inspirations (
           id, title, outfit_id, outfit_version_id, result_id, asset_id,
           scene, date, calendar_day, item_ids_json, pose_label, portrait_label,
           quality, seed, favorite, created_at
         ) VALUES (
           @id, @title, @outfitId, @outfitVersionId, @resultId, @assetId,
           @scene, @date, @calendarDay, @itemIdsJson, @poseLabel, @portraitLabel,
           @quality, @seed, @favorite, @createdAt
         )`,
      )
      .run({
        id,
        title,
        outfitId,
        outfitVersionId,
        resultId,
        assetId,
        scene,
        date,
        calendarDay,
        itemIdsJson: JSON.stringify(itemIds),
        poseLabel,
        portraitLabel,
        quality,
        seed,
        favorite: favorite ? 1 : 0,
        createdAt,
      });

    return this.find(id) as InspirationView;
  }

  public update(id: string, input: unknown): InspirationView {
    const existing = this.find(id);
    if (!existing) {
      throw new InspirationServiceError('INSPIRATION_NOT_FOUND', 'Inspiration was not found');
    }
    if (!isRecord(input)) fail('request body must be an object');
    for (const key of Object.keys(input)) {
      if (!PATCH_FIELDS.has(key)) fail(`unknown field: ${key}`);
    }
    if (Object.keys(input).length === 0) fail('update payload must not be empty');

    const sets: string[] = [];
    const params: Record<string, unknown> = { id };

    if ('title' in input && input.title !== undefined) {
      sets.push('title = @title');
      params.title = validateString(input.title, 'title', 1, 120);
    }
    if ('favorite' in input && input.favorite !== undefined) {
      if (typeof input.favorite !== 'boolean') fail('favorite must be a boolean');
      sets.push('favorite = @favorite');
      params.favorite = input.favorite ? 1 : 0;
    }
    if ('calendarDay' in input) {
      if (input.calendarDay === null || input.calendarDay === undefined) {
        sets.push('calendar_day = NULL');
      } else {
        if (!Number.isInteger(input.calendarDay) || (input.calendarDay as number) < 1 || (input.calendarDay as number) > 31) {
          fail('calendarDay must be an integer between 1 and 31');
        }
        sets.push('calendar_day = @calendarDay');
        params.calendarDay = input.calendarDay;
      }
    }
    if ('scene' in input && input.scene !== undefined) {
      sets.push('scene = @scene');
      params.scene = validateString(input.scene, 'scene', 1, 40);
    }

    if (sets.length > 0) {
      this.database
        .prepare(`UPDATE inspirations SET ${sets.join(', ')} WHERE id = @id`)
        .run(params);
    }

    return this.find(id) as InspirationView;
  }

  public remove(id: string): void {
    const result = this.database.prepare('DELETE FROM inspirations WHERE id = ?').run(id);
    if (result.changes === 0) {
      throw new InspirationServiceError('INSPIRATION_NOT_FOUND', 'Inspiration was not found');
    }
  }

  private toView(row: InspirationRow): InspirationView {
    return {
      id: row.id,
      title: row.title,
      outfitId: row.outfit_id,
      outfitVersionId: row.outfit_version_id,
      resultId: row.result_id,
      assetId: row.asset_id,
      assetContentUrl: `${this.contentBase}/${encodeURIComponent(row.asset_id)}/content`,
      scene: row.scene,
      date: row.date,
      calendarDay: row.calendar_day,
      itemIds: parseItemIds(row.item_ids_json),
      poseLabel: row.pose_label,
      portraitLabel: row.portrait_label,
      quality: row.quality,
      seed: row.seed,
      favorite: row.favorite === 1,
      createdAt: row.created_at,
    };
  }
}
