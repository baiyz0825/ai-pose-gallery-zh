import { randomUUID } from 'node:crypto';
import type { SqliteDatabase } from '../db/database.js';
import { utcNow } from '../db/database.js';
import { AssetsRepository } from '../db/repositories/assetsRepository.js';
import { DEFAULT_PORTRAIT_REF, DEFAULT_POSE_REF, SettingsService } from '../settings/settingsService.js';

export type ReferenceKind = 'poses' | 'costumes' | 'portraits';

export type UserReferenceView = {
  id: string;
  kind: ReferenceKind;
  title: string;
  subtitle: string;
  assetId: string;
  assetContentUrl: string;
  itemIds: string[];
  poseStyle: string | null;
  isDefault: boolean;
  createdAt: string;
};

export type ReferencesOverviewView = {
  items: UserReferenceView[];
  favoriteKeys: string[];
  defaults: {
    portraitRef: string;
    poseRef: string;
  };
};

type UserReferenceRow = {
  id: string;
  kind: ReferenceKind;
  title: string;
  subtitle: string;
  asset_id: string;
  item_ids_json: string;
  pose_style: string | null;
  is_default: number;
  created_at: string;
};

const VALID_KINDS = new Set<ReferenceKind>(['poses', 'costumes', 'portraits']);
const CREATE_FIELDS = new Set(['kind', 'title', 'subtitle', 'assetId', 'itemIds', 'poseStyle', 'setAsDefault']);

export class ReferencesServiceError extends Error {
  public constructor(
    public readonly code: 'VALIDATION_ERROR' | 'ASSET_NOT_FOUND' | 'REFERENCE_NOT_FOUND',
    message: string,
  ) {
    super(message);
    this.name = 'ReferencesServiceError';
  }
}

function fail(message: string): never {
  throw new ReferencesServiceError('VALIDATION_ERROR', message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validateKind(value: unknown): ReferenceKind {
  if (typeof value !== 'string' || !VALID_KINDS.has(value as ReferenceKind)) {
    fail('kind must be poses, costumes, or portraits');
  }
  return value as ReferenceKind;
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

function inferKindFromRefKey(refKey: string): ReferenceKind {
  const lower = refKey.toLowerCase();
  if (lower.includes('portrait')) return 'portraits';
  if (lower.includes('costume')) return 'costumes';
  return 'poses';
}

export class ReferencesService {
  private readonly assets: AssetsRepository;
  private readonly settings: SettingsService;

  public constructor(
    private readonly database: SqliteDatabase,
    private readonly contentBase = '/api/assets',
  ) {
    this.assets = new AssetsRepository(database);
    this.settings = new SettingsService(database);
  }

  public list(rawKind?: string): ReferencesOverviewView {
    const kind = rawKind !== undefined && rawKind.trim() !== '' ? validateKind(rawKind.trim()) : undefined;

    const itemRows = (
      kind
        ? this.database
            .prepare('SELECT * FROM user_references WHERE kind = ? ORDER BY created_at DESC, id DESC')
            .all(kind)
        : this.database
            .prepare('SELECT * FROM user_references ORDER BY created_at DESC, id DESC')
            .all()
    ) as UserReferenceRow[];

    const favRows = (
      kind
        ? this.database
            .prepare('SELECT ref_key FROM reference_favorites WHERE kind = ? ORDER BY created_at DESC, ref_key ASC')
            .all(kind)
        : this.database
            .prepare('SELECT ref_key FROM reference_favorites ORDER BY created_at DESC, ref_key ASC')
            .all()
    ) as Array<{ ref_key: string }>;

    const currentSettings = this.settings.get();

    return {
      items: itemRows.map((row) => this.toView(row)),
      favoriteKeys: favRows.map((row) => row.ref_key),
      defaults: {
        portraitRef: currentSettings.defaultPortraitRef,
        poseRef: currentSettings.defaultPoseRef,
      },
    };
  }

  public create(input: unknown): UserReferenceView {
    if (!isRecord(input)) fail('request body must be an object');
    for (const key of Object.keys(input)) {
      if (!CREATE_FIELDS.has(key)) fail(`unknown field: ${key}`);
    }

    const kind = validateKind(input.kind);
    const title = validateString(input.title, 'title', 1, 120);
    const subtitle = input.subtitle !== undefined ? validateString(input.subtitle, 'subtitle', 0, 200) : '';
    const assetId = validateString(input.assetId, 'assetId', 1, 200);
    if (!this.assets.findById(assetId)) {
      throw new ReferencesServiceError('ASSET_NOT_FOUND', 'Referenced asset was not found');
    }

    const itemIds = input.itemIds !== undefined ? validateItemIds(input.itemIds) : [];
    const poseStyle =
      input.poseStyle !== undefined && input.poseStyle !== null
        ? validateString(input.poseStyle, 'poseStyle', 1, 64)
        : null;

    let setAsDefault = false;
    if (input.setAsDefault !== undefined) {
      if (typeof input.setAsDefault !== 'boolean') fail('setAsDefault must be a boolean');
      setAsDefault = input.setAsDefault;
    }

    const id = randomUUID();
    const createdAt = utcNow();

    this.database.transaction(() => {
      if (setAsDefault) {
        this.database
          .prepare('UPDATE user_references SET is_default = 0 WHERE kind = ?')
          .run(kind);
      }

      this.database
        .prepare(
          `INSERT INTO user_references (
             id, kind, title, subtitle, asset_id, item_ids_json, pose_style, is_default, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          kind,
          title,
          subtitle,
          assetId,
          JSON.stringify(itemIds),
          poseStyle,
          setAsDefault ? 1 : 0,
          createdAt,
        );

      if (setAsDefault && (kind === 'portraits' || kind === 'poses')) {
        const settingKey = kind === 'portraits' ? 'defaultPortraitRef' : 'defaultPoseRef';
        this.database
          .prepare(
            `INSERT INTO app_settings (key, value_json, updated_at)
             VALUES (?, ?, ?)
             ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
          )
          .run(settingKey, JSON.stringify(`user:${id}`), createdAt);
      }
    })();

    const row = this.database
      .prepare('SELECT * FROM user_references WHERE id = ?')
      .get(id) as UserReferenceRow;
    return this.toView(row);
  }

  public remove(id: string): void {
    const existing = this.database
      .prepare('SELECT * FROM user_references WHERE id = ?')
      .get(id) as UserReferenceRow | undefined;
    if (!existing) {
      throw new ReferencesServiceError('REFERENCE_NOT_FOUND', 'User reference was not found');
    }

    const refValue = `user:${id}`;
    const now = utcNow();

    this.database.transaction(() => {
      this.database.prepare('DELETE FROM user_references WHERE id = ?').run(id);
      this.database.prepare('DELETE FROM reference_favorites WHERE ref_key = ?').run(refValue);

      if (existing.kind === 'portraits' || existing.kind === 'poses') {
        const settingKey = existing.kind === 'portraits' ? 'defaultPortraitRef' : 'defaultPoseRef';
        const fallback = existing.kind === 'portraits' ? DEFAULT_PORTRAIT_REF : DEFAULT_POSE_REF;
        const row = this.database
          .prepare('SELECT value_json FROM app_settings WHERE key = ?')
          .get(settingKey) as { value_json: string } | undefined;
        if (row) {
          try {
            if (JSON.parse(row.value_json) === refValue) {
              this.database
                .prepare('UPDATE app_settings SET value_json = ?, updated_at = ? WHERE key = ?')
                .run(JSON.stringify(fallback), now, settingKey);
            }
          } catch {
            // ignore malformed setting
          }
        }
      }
    })();
  }

  public toggleFavorite(rawRefKey: string, input?: unknown): { refKey: string; favorite: boolean } {
    const refKey = validateString(rawRefKey, 'refKey', 1, 200);
    let kind: ReferenceKind | undefined;
    if (input !== undefined && input !== null) {
      if (!isRecord(input)) fail('request body must be an object');
      for (const key of Object.keys(input)) {
        if (key !== 'kind') fail(`unknown field: ${key}`);
      }
      if (input.kind !== undefined) {
        kind = validateKind(input.kind);
      }
    }

    if (!kind && refKey.startsWith('user:')) {
      const userId = refKey.slice('user:'.length);
      const userRow = this.database
        .prepare('SELECT kind FROM user_references WHERE id = ?')
        .get(userId) as { kind: ReferenceKind } | undefined;
      if (userRow) kind = userRow.kind;
    }

    const resolvedKind = kind ?? inferKindFromRefKey(refKey);
    const existing = this.database
      .prepare('SELECT ref_key FROM reference_favorites WHERE ref_key = ?')
      .get(refKey);

    if (existing) {
      this.database.prepare('DELETE FROM reference_favorites WHERE ref_key = ?').run(refKey);
      return { refKey, favorite: false };
    }

    this.database
      .prepare('INSERT INTO reference_favorites (ref_key, kind, created_at) VALUES (?, ?, ?)')
      .run(refKey, resolvedKind, utcNow());
    return { refKey, favorite: true };
  }

  private toView(row: UserReferenceRow): UserReferenceView {
    return {
      id: row.id,
      kind: row.kind,
      title: row.title,
      subtitle: row.subtitle,
      assetId: row.asset_id,
      assetContentUrl: `${this.contentBase}/${encodeURIComponent(row.asset_id)}/content`,
      itemIds: parseItemIds(row.item_ids_json),
      poseStyle: row.pose_style,
      isDefault: row.is_default === 1,
      createdAt: row.created_at,
    };
  }
}
