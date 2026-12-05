import type { SqliteDatabase } from '../db/database.js';
import { WardrobeRepository } from '../wardrobe/wardrobeRepository.js';
import { OutfitRepository, type OutfitMemberInput, type OutfitMemberRecord, type OutfitRecord, type OutfitVersionRecord } from './outfitRepository.js';

const CREATE_FIELDS = new Set(['name', 'members']);
const VERSION_FIELDS = new Set(['members']);

export type OutfitMemberView = {
  id: string;
  slot: string;
  wardrobeItemVersionId: string;
  snapshot: unknown;
  createdAt: string;
};

export type OutfitVersionView = {
  id: string;
  outfitId: string;
  version: number;
  snapshot: unknown;
  createdAt: string;
  members: OutfitMemberView[];
};

export type OutfitView = {
  id: string;
  name: string;
  createdAt: string;
  currentVersion: OutfitVersionView;
};

export class OutfitServiceError extends Error {
  public constructor(
    public readonly code: 'VALIDATION_ERROR' | 'OUTFIT_NOT_FOUND' | 'WARDROBE_VERSION_NOT_FOUND' | 'WARDROBE_ARCHIVED' | 'OUTFIT_CONFLICT',
    message: string,
  ) {
    super(message);
    this.name = 'OutfitServiceError';
  }
}

function fail(message: string): never { throw new OutfitServiceError('VALIDATION_ERROR', message); }

function ensureObject(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) fail('request body must be an object');
  return value as Record<string, unknown>;
}

function rejectUnknown(value: Record<string, unknown>, allowed: Set<string>): void {
  for (const key of Object.keys(value)) if (!allowed.has(key)) fail(`unknown field: ${key}`);
}

function text(value: unknown, field: string, max: number): string {
  if (typeof value !== 'string') fail(`${field} must be a string`);
  const result = value.trim();
  if (result.length < 1 || result.length > max) fail(`${field} must be 1-${max} characters after trimming`);
  return result;
}

function parseMembers(value: unknown, wardrobe: WardrobeRepository): OutfitMemberInput[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 32) fail('members must contain 1-32 values');
  const slots = new Set<string>();
  const wardrobeVersions = new Set<string>();
  return value.map((entry) => {
    const member = ensureObject(entry);
    rejectUnknown(member, new Set(['slot', 'wardrobeItemVersionId']));
    const slot = text(member.slot, 'slot', 64);
    if (!/^[a-z0-9][a-z0-9_-]*$/i.test(slot)) fail('slot must contain letters, numbers, underscores, or hyphens');
    if (slots.has(slot)) fail(`duplicate slot: ${slot}`);
    slots.add(slot);
    const wardrobeItemVersionId = text(member.wardrobeItemVersionId, 'wardrobeItemVersionId', 200);
    if (wardrobeVersions.has(wardrobeItemVersionId)) fail(`duplicate wardrobe item version: ${wardrobeItemVersionId}`);
    wardrobeVersions.add(wardrobeItemVersionId);
    const version = wardrobe.findVersionById(wardrobeItemVersionId);
    if (!version) throw new OutfitServiceError('WARDROBE_VERSION_NOT_FOUND', 'Wardrobe item version was not found');
    const item = wardrobe.findItemById(version.wardrobeItemId);
    if (!item) throw new OutfitServiceError('WARDROBE_VERSION_NOT_FOUND', 'Wardrobe item was not found');
    if (item.status === 'archived' || (typeof version.snapshot === 'object' && version.snapshot !== null && (version.snapshot as Record<string, unknown>).status === 'archived')) {
      throw new OutfitServiceError('WARDROBE_ARCHIVED', 'Wardrobe item version is archived');
    }
    return { slot, wardrobeItemVersionId, snapshot: cloneJson(version.snapshot) };
  });
}

function cloneJson<T>(value: T): T {
  try { return JSON.parse(JSON.stringify(value)) as T; } catch { throw new OutfitServiceError('VALIDATION_ERROR', 'member snapshot must be JSON serializable'); }
}

function normalizeCreate(input: unknown, wardrobe: WardrobeRepository): { name: string; members: OutfitMemberInput[] } {
  const body = ensureObject(input);
  rejectUnknown(body, CREATE_FIELDS);
  return { name: text(body.name, 'name', 120), members: parseMembers(body.members, wardrobe) };
}

function normalizeVersion(input: unknown, wardrobe: WardrobeRepository): { members: OutfitMemberInput[] } {
  const body = ensureObject(input);
  rejectUnknown(body, VERSION_FIELDS);
  return { members: parseMembers(body.members, wardrobe) };
}

export class OutfitService {
  private readonly outfits: OutfitRepository;
  private readonly wardrobe: WardrobeRepository;

  public constructor(private readonly database: SqliteDatabase) {
    this.outfits = new OutfitRepository(database);
    this.wardrobe = new WardrobeRepository(database);
  }

  public list(): OutfitView[] { return this.outfits.list().map((outfit) => this.toView(outfit)); }

  public find(id: string): OutfitView | undefined {
    const outfit = this.outfits.findById(id);
    return outfit ? this.toView(outfit) : undefined;
  }

  public create(input: unknown): OutfitView {
    const normalized = normalizeCreate(input, this.wardrobe);
    try { return this.toView(this.outfits.createWithVersion(normalized.name, normalized.members).outfit); }
    catch (error) { if (isUniqueConstraint(error)) throw new OutfitServiceError('OUTFIT_CONFLICT', 'An outfit with this name already exists'); throw error; }
  }

  public createVersion(id: string, input: unknown): OutfitView {
    const outfit = this.outfits.findById(id);
    if (!outfit) throw new OutfitServiceError('OUTFIT_NOT_FOUND', 'Outfit was not found');
    const normalized = normalizeVersion(input, this.wardrobe);
    try { this.outfits.createVersion(id, normalized.members); }
    catch (error) { if (isUniqueConstraint(error)) throw new OutfitServiceError('OUTFIT_CONFLICT', 'Outfit version conflicts with an existing member'); throw error; }
    return this.toView(outfit);
  }

  public listVersions(id: string): OutfitVersionView[] {
    if (!this.outfits.findById(id)) throw new OutfitServiceError('OUTFIT_NOT_FOUND', 'Outfit was not found');
    return this.outfits.listVersions(id).map((version) => this.versionView(version));
  }

  private toView(outfit: OutfitRecord): OutfitView {
    const version = this.outfits.findCurrentVersion(outfit.id);
    if (!version) throw new OutfitServiceError('OUTFIT_NOT_FOUND', 'Outfit has no version');
    return { id: outfit.id, name: outfit.name, createdAt: outfit.createdAt, currentVersion: this.versionView(version) };
  }

  private versionView(version: OutfitVersionRecord): OutfitVersionView {
    return {
      id: version.id,
      outfitId: version.outfitId,
      version: version.version,
      snapshot: version.snapshot,
      createdAt: version.createdAt,
      members: this.outfits.listMembers(version.id).map((member) => this.memberView(member)),
    };
  }

  private memberView(member: OutfitMemberRecord): OutfitMemberView {
    return { id: member.id, slot: member.slot, wardrobeItemVersionId: member.wardrobeItemVersionId, snapshot: member.snapshot, createdAt: member.createdAt };
  }
}

function isUniqueConstraint(error: unknown): boolean { return error instanceof Error && /UNIQUE constraint failed/.test(error.message); }
