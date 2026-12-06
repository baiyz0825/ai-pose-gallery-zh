import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { SqliteDatabase } from '../database.js';
import { assertUtcIso, utcNow } from '../database.js';

export type JsonValue = null | boolean | string | number | JsonValue[] | { [key: string]: JsonValue };
export type TaskStatus = 'pending' | 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'completed';
export type ComfyJobStatus = TaskStatus;
export type ResultStatus = TaskStatus;

export type RenderRecipeInput = {
  id?: string;
  inputKind: string;
  assetId?: string | null;
  wardrobeItemVersionId?: string | null;
  outfitVersionId?: string | null;
  snapshot: unknown;
  position: number;
  createdAt?: string;
};

export type CreateRenderRecipeInput = {
  id?: string;
  name: string;
  version: number;
  recipe: unknown;
  snapshot: unknown;
  inputs?: RenderRecipeInput[];
  createdAt?: string;
};

export type RenderRecipeRecord = {
  id: string;
  name: string;
  version: number;
  recipe: unknown;
  snapshot: unknown;
  createdAt: string;
};

export type RenderRecipeInputRecord = Omit<RenderRecipeInput, 'snapshot' | 'createdAt'> & {
  snapshot: unknown;
  createdAt: string;
};

export type CreateTaskInput = {
  id?: string;
  kind: string;
  status?: TaskStatus;
  snapshot: unknown;
  idempotencyKey?: string | null;
  createdAt?: string;
};

export type CreateTaskWithComfyJobInput = {
  task: CreateTaskInput;
  job: Omit<CreateComfyJobInput, 'taskId'>;
};

export type CreateTaskWithComfyJobResult = {
  task: TaskRecord;
  job: ComfyJobRecord;
  reused: boolean;
};

export type RenderQuality = 'fast' | 'standard' | 'hd';

export type TaskRecord = {
  id: string;
  kind: string;
  status: TaskStatus;
  snapshot: unknown;
  idempotencyKey: string | null;
  outfitId: string | null;
  quality: RenderQuality;
  creditCost: number;
  createdAt: string;
};

export type CreateComfyJobInput = {
  id?: string;
  taskId: string;
  externalJobId?: string | null;
  status: ComfyJobStatus;
  workflow: unknown;
  snapshot: unknown;
  createdAt?: string;
};

export type ComfyJobRecord = {
  id: string;
  taskId: string;
  externalJobId: string | null;
  status: ComfyJobStatus;
  workflow: unknown;
  snapshot: unknown;
  createdAt: string;
};

export type CreateResultInput = {
  id?: string;
  taskId: string;
  comfyJobId?: string | null;
  assetId?: string | null;
  outputKey?: string | null;
  idempotencyKey?: string | null;
  status: ResultStatus;
  snapshot: unknown;
  createdAt?: string;
};

export type ResultRecord = {
  id: string;
  taskId: string;
  comfyJobId: string | null;
  assetId: string | null;
  outputKey: string | null;
  idempotencyKey: string | null;
  status: ResultStatus;
  snapshot: unknown;
  createdAt: string;
};

type RecipeRow = {
  id: string;
  name: string;
  version: number;
  recipe_json: string;
  snapshot_json: string;
  created_at: string;
};

type RecipeInputRow = {
  id: string;
  render_recipe_id: string;
  input_kind: string;
  asset_id: string | null;
  wardrobe_item_version_id: string | null;
  outfit_version_id: string | null;
  snapshot_json: string;
  position: number;
  created_at: string;
};

type TaskRow = {
  id: string;
  kind: string;
  status: TaskStatus;
  snapshot_json: string;
  idempotency_key: string | null;
  outfit_id?: string | null;
  quality?: RenderQuality;
  credit_cost?: number;
  created_at: string;
};

type ComfyJobRow = {
  id: string;
  task_id: string;
  external_job_id: string;
  status: ComfyJobStatus;
  workflow_json: string;
  snapshot_json: string;
  created_at: string;
};

type ResultRow = {
  id: string;
  task_id: string;
  comfy_job_id: string | null;
  asset_id: string | null;
  output_key: string | null;
  idempotency_key: string | null;
  status: ResultStatus;
  snapshot_json: string;
  created_at: string;
};

function assertNonEmpty(value: string, fieldName: string): void {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`${fieldName} must be a non-empty string`);
  }
}

function assertPositiveInteger(value: number, fieldName: string): void {
  if (!Number.isInteger(value) || value <= 0) throw new Error(`${fieldName} must be a positive integer`);
}

function assertNonNegativeInteger(value: number, fieldName: string): void {
  if (!Number.isInteger(value) || value < 0) throw new Error(`${fieldName} must be a non-negative integer`);
}

function assertOptionalKey(value: string | null | undefined, fieldName: string): void {
  if (value !== null && value !== undefined) assertNonEmpty(value, fieldName);
}

function encodeJson(value: unknown, fieldName: string): string {
  const seen = new WeakSet<object>();
  const visit = (current: unknown, path: string): void => {
    if (current === null) return;
    switch (typeof current) {
      case 'string':
      case 'boolean':
        return;
      case 'number':
        if (!Number.isFinite(current)) throw new Error(`${fieldName}${path} must contain finite JSON numbers`);
        return;
      case 'undefined':
      case 'bigint':
      case 'function':
      case 'symbol':
        throw new Error(`${fieldName}${path} contains a non-JSON value`);
      case 'object':
        if (seen.has(current)) throw new Error(`${fieldName}${path} contains a cyclic value`);
        if (current instanceof Date || current instanceof RegExp || current instanceof Map || current instanceof Set) {
          throw new Error(`${fieldName}${path} contains a non-JSON object`);
        }
        seen.add(current);
        if (Array.isArray(current)) {
          current.forEach((item, index) => visit(item, `${path}[${index}]`));
        } else {
          const prototype = Object.getPrototypeOf(current);
          if (prototype !== Object.prototype && prototype !== null) {
            throw new Error(`${fieldName}${path} contains a non-JSON object`);
          }
          for (const key of Object.keys(current)) visit((current as Record<string, unknown>)[key], `${path}.${key}`);
        }
        seen.delete(current);
        return;
    }
  };
  visit(value, '');
  const encoded = JSON.stringify(value);
  if (encoded === undefined) throw new Error(`${fieldName} must be JSON serializable`);
  return encoded;
}

function parseJson(value: string, fieldName: string): unknown {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    throw new Error(`Stored ${fieldName} is invalid JSON`);
  }
}

function sameJson(left: string, right: string): boolean {
  return isDeepStrictEqual(parseJson(left, 'value'), parseJson(right, 'value'));
}

function isUniqueConstraint(error: unknown): boolean {
  return error instanceof Error && /unique constraint|SQLITE_CONSTRAINT_UNIQUE/i.test(error.message);
}

function toRecipe(row: RecipeRow): RenderRecipeRecord {
  return {
    id: row.id,
    name: row.name,
    version: row.version,
    recipe: parseJson(row.recipe_json, 'recipe'),
    snapshot: parseJson(row.snapshot_json, 'recipe snapshot'),
    createdAt: row.created_at,
  };
}

function toRecipeInput(row: RecipeInputRow): RenderRecipeInputRecord {
  return {
    id: row.id,
    inputKind: row.input_kind,
    assetId: row.asset_id,
    wardrobeItemVersionId: row.wardrobe_item_version_id,
    outfitVersionId: row.outfit_version_id,
    snapshot: parseJson(row.snapshot_json, 'recipe input snapshot'),
    position: row.position,
    createdAt: row.created_at,
  };
}

function toTask(row: TaskRow): TaskRecord {
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    snapshot: parseJson(row.snapshot_json, 'task snapshot'),
    idempotencyKey: row.idempotency_key,
    outfitId: row.outfit_id ?? null,
    quality: row.quality ?? 'standard',
    creditCost: row.credit_cost ?? 0,
    createdAt: row.created_at,
  };
}

function toComfyJob(row: ComfyJobRow): ComfyJobRecord {
  return {
    id: row.id,
    taskId: row.task_id,
    externalJobId: row.external_job_id,
    status: row.status,
    workflow: parseJson(row.workflow_json, 'Comfy job workflow'),
    snapshot: parseJson(row.snapshot_json, 'Comfy job snapshot'),
    createdAt: row.created_at,
  };
}

function toResult(row: ResultRow): ResultRecord {
  return {
    id: row.id,
    taskId: row.task_id,
    comfyJobId: row.comfy_job_id,
    assetId: row.asset_id,
    outputKey: row.output_key,
    idempotencyKey: row.idempotency_key,
    status: row.status,
    snapshot: parseJson(row.snapshot_json, 'result snapshot'),
    createdAt: row.created_at,
  };
}

const taskTransitions: Record<TaskStatus, readonly TaskStatus[]> = {
  pending: ['pending', 'queued', 'running', 'succeeded', 'failed', 'cancelled'],
  queued: ['queued', 'running', 'failed', 'cancelled'],
  running: ['running', 'succeeded', 'failed', 'cancelled', 'completed'],
  succeeded: ['succeeded'],
  failed: ['failed'],
  cancelled: ['cancelled'],
  completed: ['completed'],
};

function assertTaskStatus(value: string): asserts value is TaskStatus {
  if (!Object.hasOwn(taskTransitions, value)) throw new Error(`Unknown task status: ${value}`);
}

function assertTransition(from: TaskStatus, to: TaskStatus): void {
  assertTaskStatus(from);
  assertTaskStatus(to);
  if (!taskTransitions[from].includes(to)) throw new Error(`Invalid task status transition from ${from} to ${to}`);
}

export class RenderTasksRepository {
  public constructor(private readonly database: SqliteDatabase) {}

  public createRecipe(input: CreateRenderRecipeInput): RenderRecipeRecord {
    assertNonEmpty(input.name, 'name');
    assertPositiveInteger(input.version, 'version');
    const recipeJson = encodeJson(input.recipe, 'recipe');
    const snapshotJson = encodeJson(input.snapshot, 'recipe snapshot');
    const createdAt = input.createdAt ?? utcNow();
    assertUtcIso(createdAt, 'createdAt');
    const inputs = (input.inputs ?? []).map((recipeInput) => this.validateRecipeInput(recipeInput));
    const id = input.id ?? randomUUID();
    this.database.transaction(() => {
      this.database.prepare(`
        INSERT INTO render_recipes (id, name, version, recipe_json, snapshot_json, created_at)
        VALUES (@id, @name, @version, @recipeJson, @snapshotJson, @createdAt)
      `).run({ id, name: input.name, version: input.version, recipeJson, snapshotJson, createdAt });
      const insert = this.database.prepare(`
        INSERT INTO render_recipe_inputs
          (id, render_recipe_id, input_kind, asset_id, wardrobe_item_version_id, outfit_version_id, snapshot_json, position, created_at)
        VALUES (@id, @recipeId, @inputKind, @assetId, @wardrobeItemVersionId, @outfitVersionId, @snapshotJson, @position, @createdAt)
      `);
      for (const recipeInput of inputs) {
        insert.run({
          id: recipeInput.id ?? randomUUID(),
          recipeId: id,
          inputKind: recipeInput.inputKind,
          assetId: recipeInput.assetId ?? null,
          wardrobeItemVersionId: recipeInput.wardrobeItemVersionId ?? null,
          outfitVersionId: recipeInput.outfitVersionId ?? null,
          snapshotJson: recipeInput.snapshotJson,
          position: recipeInput.position,
          createdAt: recipeInput.createdAt,
        });
      }
    })();
    const recipe = this.findRecipeById(id);
    if (!recipe) throw new Error(`Render recipe ${id} was not created`);
    return recipe;
  }

  public findRecipeById(id: string): RenderRecipeRecord | undefined {
    const row = this.database.prepare('SELECT * FROM render_recipes WHERE id = ?').get(id) as RecipeRow | undefined;
    return row ? toRecipe(row) : undefined;
  }

  public findRecipe(name: string, version: number): RenderRecipeRecord | undefined {
    const row = this.database.prepare('SELECT * FROM render_recipes WHERE name = ? AND version = ?').get(name, version) as RecipeRow | undefined;
    return row ? toRecipe(row) : undefined;
  }

  public findRecipeByNameAndVersion(name: string, version: number): RenderRecipeRecord | undefined {
    return this.findRecipe(name, version);
  }

  public listRecipes(): RenderRecipeRecord[] {
    return (this.database.prepare('SELECT * FROM render_recipes ORDER BY name, version').all() as RecipeRow[]).map(toRecipe);
  }

  public addRecipeInput(recipeId: string, input: RenderRecipeInput): RenderRecipeInputRecord {
    const validated = this.validateRecipeInput(input);
    const createdAt = validated.createdAt;
    const id = validated.id ?? randomUUID();
    this.database.prepare(`
      INSERT INTO render_recipe_inputs
        (id, render_recipe_id, input_kind, asset_id, wardrobe_item_version_id, outfit_version_id, snapshot_json, position, created_at)
      VALUES (@id, @recipeId, @inputKind, @assetId, @wardrobeItemVersionId, @outfitVersionId, @snapshotJson, @position, @createdAt)
    `).run({
      id,
      recipeId,
      inputKind: validated.inputKind,
      assetId: validated.assetId ?? null,
      wardrobeItemVersionId: validated.wardrobeItemVersionId ?? null,
      outfitVersionId: validated.outfitVersionId ?? null,
      snapshotJson: validated.snapshotJson,
      position: validated.position,
      createdAt,
    });
    const row = this.database.prepare('SELECT * FROM render_recipe_inputs WHERE id = ?').get(id) as RecipeInputRow | undefined;
    if (!row) throw new Error(`Render recipe input ${id} was not created`);
    return toRecipeInput(row);
  }

  public createRecipeInput(recipeId: string, input: RenderRecipeInput): RenderRecipeInputRecord {
    return this.addRecipeInput(recipeId, input);
  }

  public listRecipeInputs(recipeId: string): RenderRecipeInputRecord[] {
    return (this.database.prepare('SELECT * FROM render_recipe_inputs WHERE render_recipe_id = ? ORDER BY position').all(recipeId) as RecipeInputRow[]).map(toRecipeInput);
  }

  public createTask(input: CreateTaskInput): TaskRecord {
    assertNonEmpty(input.kind, 'kind');
    const status = input.status ?? 'pending';
    assertTaskStatus(status);
    const snapshotJson = encodeJson(input.snapshot, 'task snapshot');
    assertOptionalKey(input.idempotencyKey, 'idempotencyKey');
    const createdAt = input.createdAt ?? utcNow();
    assertUtcIso(createdAt, 'createdAt');
    const id = input.id ?? randomUUID();
    const taskId = this.database.transaction(() => {
      if (input.idempotencyKey) {
        const existing = this.database.prepare('SELECT * FROM tasks WHERE idempotency_key = ?').get(input.idempotencyKey) as TaskRow | undefined;
        if (existing) {
          if (
            existing.id !== (input.id ?? existing.id) ||
            existing.kind !== input.kind ||
            existing.status !== status ||
            (input.createdAt !== undefined && existing.created_at !== createdAt) ||
            !sameJson(existing.snapshot_json, snapshotJson)
          ) {
            throw new Error(`Task idempotency conflict for key ${input.idempotencyKey}`);
          }
          return existing.id;
        }
      }
      this.database.prepare(`
        INSERT INTO tasks (id, kind, status, snapshot_json, idempotency_key, created_at)
        VALUES (@id, @kind, @status, @snapshotJson, @idempotencyKey, @createdAt)
      `).run({ id, kind: input.kind, status, snapshotJson, idempotencyKey: input.idempotencyKey ?? null, createdAt });
      return id;
    })();
    const task = this.findTaskById(taskId);
    if (!task) throw new Error(`Task ${taskId} was not created`);
    return task;
  }

  public createTaskWithComfyJob(input: CreateTaskWithComfyJobInput): CreateTaskWithComfyJobResult {
    const taskInput = input.task;
    assertNonEmpty(taskInput.kind, 'kind');
    const taskStatus = taskInput.status ?? 'pending';
    assertTaskStatus(taskStatus);
    const taskSnapshotJson = encodeJson(taskInput.snapshot, 'task snapshot');
    assertOptionalKey(taskInput.idempotencyKey, 'idempotencyKey');
    const taskCreatedAt = taskInput.createdAt ?? utcNow();
    assertUtcIso(taskCreatedAt, 'createdAt');
    const taskId = taskInput.id ?? randomUUID();
    const jobInput = input.job;
    assertComfyStatus(jobInput.status);
    if (jobInput.externalJobId !== null && jobInput.externalJobId !== undefined) assertNonEmpty(jobInput.externalJobId, 'externalJobId');
    const workflowJson = encodeJson(jobInput.workflow, 'Comfy job workflow');
    const jobSnapshotJson = encodeJson(jobInput.snapshot, 'Comfy job snapshot');
    const jobCreatedAt = jobInput.createdAt ?? taskCreatedAt;
    assertUtcIso(jobCreatedAt, 'createdAt');
    if (taskInput.idempotencyKey) {
      const existingTask = this.findTaskByIdempotencyKey(taskInput.idempotencyKey);
      if (existingTask) {
        if (
          existingTask.id !== (taskInput.id ?? existingTask.id) ||
          existingTask.kind !== taskInput.kind ||
          existingTask.status !== taskStatus ||
          (taskInput.createdAt !== undefined && existingTask.createdAt !== taskCreatedAt) ||
          !sameJson(JSON.stringify(existingTask.snapshot), taskSnapshotJson)
        ) {
          throw new Error(`Task idempotency conflict for key ${taskInput.idempotencyKey}`);
        }
        const existingJob = this.listComfyJobs(existingTask.id)[0];
        if (!existingJob || !sameJson(JSON.stringify(existingJob.workflow), workflowJson) || !sameJson(JSON.stringify(existingJob.snapshot), jobSnapshotJson)) {
          throw new Error(`Task idempotency conflict for key ${taskInput.idempotencyKey}`);
        }
        return { task: existingTask, job: existingJob, reused: true };
      }
    }
    const jobId = jobInput.id ?? randomUUID();
    let created: { taskId: string; jobId: string; reused: boolean };
    try {
      created = this.database.transaction(() => {
      if (taskInput.idempotencyKey) {
        const existing = this.database.prepare('SELECT * FROM tasks WHERE idempotency_key = ?').get(taskInput.idempotencyKey) as TaskRow | undefined;
        if (existing) {
          if (
            existing.id !== (taskInput.id ?? existing.id) ||
            existing.kind !== taskInput.kind ||
            (taskInput.createdAt !== undefined && existing.created_at !== taskCreatedAt) ||
            !sameJson(existing.snapshot_json, taskSnapshotJson)
          ) throw new Error(`Task idempotency conflict for key ${taskInput.idempotencyKey}`);
          const existingJob = this.database.prepare('SELECT id FROM comfy_jobs WHERE task_id = ? ORDER BY created_at, id LIMIT 1').get(existing.id) as { id: string } | undefined;
          if (!existingJob) throw new Error(`Task ${existing.id} has no Comfy job`);
          return { taskId: existing.id, jobId: existingJob.id, reused: true };
        }
      }
      this.database.prepare(`
        INSERT INTO tasks (id, kind, status, snapshot_json, idempotency_key, created_at)
        VALUES (@id, @kind, @status, @snapshotJson, @idempotencyKey, @createdAt)
      `).run({ id: taskId, kind: taskInput.kind, status: taskStatus, snapshotJson: taskSnapshotJson, idempotencyKey: taskInput.idempotencyKey ?? null, createdAt: taskCreatedAt });
      this.database.prepare(`
        INSERT INTO comfy_jobs (id, task_id, external_job_id, status, workflow_json, snapshot_json, created_at)
        VALUES (@id, @taskId, @externalJobId, @status, @workflowJson, @snapshotJson, @createdAt)
      `).run({ id: jobId, taskId, externalJobId: jobInput.externalJobId ?? null, status: jobInput.status, workflowJson, snapshotJson: jobSnapshotJson, createdAt: jobCreatedAt });
      return { taskId, jobId, reused: false };
      })();
    } catch (error) {
      if (!taskInput.idempotencyKey || !isUniqueConstraint(error)) throw error;
      const existing = this.findTaskByIdempotencyKey(taskInput.idempotencyKey);
      if (!existing) throw error;
      if (
        existing.id !== (taskInput.id ?? existing.id) ||
        existing.kind !== taskInput.kind ||
        (taskInput.createdAt !== undefined && existing.createdAt !== taskCreatedAt) ||
        !sameJson(JSON.stringify(existing.snapshot), taskSnapshotJson)
      ) throw new Error(`Task idempotency conflict for key ${taskInput.idempotencyKey}`);
      const existingJob = this.listComfyJobs(existing.id)[0];
      if (!existingJob) throw new Error(`Task ${existing.id} has no Comfy job`);
      created = { taskId: existing.id, jobId: existingJob.id, reused: true };
    }
    const task = this.findTaskById(created.taskId);
    const job = this.findComfyJobById(created.jobId);
    if (!task || !job) throw new Error('Render task or Comfy job was not created');
    return { task, job, reused: created.reused };
  }

  public findTaskById(id: string): TaskRecord | undefined {
    const row = this.database.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as TaskRow | undefined;
    return row ? toTask(row) : undefined;
  }

  public findTaskByIdempotencyKey(key: string): TaskRecord | undefined {
    const row = this.database.prepare('SELECT * FROM tasks WHERE idempotency_key = ?').get(key) as TaskRow | undefined;
    return row ? toTask(row) : undefined;
  }

  public listTasks(): TaskRecord[] {
    return (this.database.prepare('SELECT * FROM tasks ORDER BY created_at, id').all() as TaskRow[]).map(toTask);
  }

  public listTasksPage(limit = 20, offset = 0): TaskRecord[] {
    return (
      this.database
        .prepare('SELECT * FROM tasks ORDER BY created_at DESC, rowid DESC LIMIT ? OFFSET ?')
        .all(limit, offset) as TaskRow[]
    ).map(toTask);
  }

  public updateTaskMeta(id: string, meta: { outfitId?: string | null; quality?: RenderQuality; creditCost?: number }): void {
    const sets: string[] = [];
    const params: Record<string, unknown> = { id };
    if (meta.outfitId !== undefined) {
      sets.push('outfit_id = @outfitId');
      params.outfitId = meta.outfitId;
    }
    if (meta.quality !== undefined) {
      sets.push('quality = @quality');
      params.quality = meta.quality;
    }
    if (meta.creditCost !== undefined) {
      sets.push('credit_cost = @creditCost');
      params.creditCost = meta.creditCost;
    }
    if (sets.length === 0) return;
    this.database.prepare(`UPDATE tasks SET ${sets.join(', ')} WHERE id = @id`).run(params);
  }

  public updateTaskStatus(id: string, status: TaskStatus): TaskRecord {
    assertTaskStatus(status);
    this.database.transaction(() => {
      const row = this.database.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as TaskRow | undefined;
      if (!row) throw new Error(`Task ${id} was not found`);
      assertTransition(row.status, status);
      this.database.prepare('UPDATE tasks SET status = ? WHERE id = ?').run(status, id);
    })();
    const task = this.findTaskById(id);
    if (!task) throw new Error(`Task ${id} was not found after status update`);
    return task;
  }

  public setTaskStatus(id: string, status: TaskStatus): TaskRecord {
    return this.updateTaskStatus(id, status);
  }

  public createComfyJob(input: CreateComfyJobInput): ComfyJobRecord {
    assertNonEmpty(input.taskId, 'taskId');
    if (input.externalJobId !== null && input.externalJobId !== undefined) assertNonEmpty(input.externalJobId, 'externalJobId');
    assertComfyStatus(input.status);
    const workflowJson = encodeJson(input.workflow, 'Comfy job workflow');
    const snapshotJson = encodeJson(input.snapshot, 'Comfy job snapshot');
    const createdAt = input.createdAt ?? utcNow();
    assertUtcIso(createdAt, 'createdAt');
    const id = input.id ?? randomUUID();
    this.database.transaction(() => {
      this.database.prepare(`
        INSERT INTO comfy_jobs (id, task_id, external_job_id, status, workflow_json, snapshot_json, created_at)
        VALUES (@id, @taskId, @externalJobId, @status, @workflowJson, @snapshotJson, @createdAt)
      `).run({ id, taskId: input.taskId, externalJobId: input.externalJobId ?? null, status: input.status, workflowJson, snapshotJson, createdAt });
    })();
    const job = this.findComfyJobById(id);
    if (!job) throw new Error(`Comfy job ${id} was not created`);
    return job;
  }

  public findComfyJobById(id: string): ComfyJobRecord | undefined {
    const row = this.database.prepare('SELECT * FROM comfy_jobs WHERE id = ?').get(id) as ComfyJobRow | undefined;
    return row ? toComfyJob(row) : undefined;
  }

  public findComfyJobByExternalId(externalJobId: string): ComfyJobRecord | undefined {
    const row = this.database.prepare('SELECT * FROM comfy_jobs WHERE external_job_id = ?').get(externalJobId) as ComfyJobRow | undefined;
    return row ? toComfyJob(row) : undefined;
  }

  public updateComfyJobExternalId(id: string, externalJobId: string | null): ComfyJobRecord {
    if (externalJobId !== null) assertNonEmpty(externalJobId, 'externalJobId');
    const result = this.database.prepare('UPDATE comfy_jobs SET external_job_id = ? WHERE id = ?').run(externalJobId, id);
    if (result.changes === 0) throw new Error(`Comfy job ${id} was not found`);
    return this.findComfyJobById(id) as ComfyJobRecord;
  }

  public updateComfyJobWorkflow(id: string, workflow: unknown): ComfyJobRecord {
    const workflowJson = encodeJson(workflow, 'Comfy job workflow');
    const result = this.database.prepare('UPDATE comfy_jobs SET workflow_json = ? WHERE id = ?').run(workflowJson, id);
    if (result.changes === 0) throw new Error(`Comfy job ${id} was not found`);
    return this.findComfyJobById(id) as ComfyJobRecord;
  }

  public listComfyJobs(taskId: string): ComfyJobRecord[] {
    return (this.database.prepare('SELECT * FROM comfy_jobs WHERE task_id = ? ORDER BY created_at, id').all(taskId) as ComfyJobRow[]).map(toComfyJob);
  }

  public updateComfyJobStatus(id: string, status: ComfyJobStatus): ComfyJobRecord {
    assertComfyStatus(status);
    const row = this.database.prepare('SELECT * FROM comfy_jobs WHERE id = ?').get(id) as ComfyJobRow | undefined;
    if (!row) throw new Error(`Comfy job ${id} was not found`);
    assertComfyStatus(row.status);
    if (row.status !== status && !comfyTransitions[row.status].includes(status)) {
      throw new Error(`Invalid Comfy job status transition from ${row.status} to ${status}`);
    }
    this.database.prepare('UPDATE comfy_jobs SET status = ? WHERE id = ?').run(status, id);
    return this.findComfyJobById(id) as ComfyJobRecord;
  }

  public createResult(input: CreateResultInput): ResultRecord {
    assertNonEmpty(input.taskId, 'taskId');
    assertResultStatus(input.status);
    assertOptionalKey(input.outputKey, 'outputKey');
    assertOptionalKey(input.idempotencyKey, 'idempotencyKey');
    const snapshotJson = encodeJson(input.snapshot, 'result snapshot');
    const createdAt = input.createdAt ?? utcNow();
    assertUtcIso(createdAt, 'createdAt');
    const id = input.id ?? randomUUID();
    const resultId = this.database.transaction(() => {
      if (input.comfyJobId) {
        const job = this.database.prepare('SELECT task_id FROM comfy_jobs WHERE id = ?').get(input.comfyJobId) as { task_id: string } | undefined;
        if (!job) throw new Error(`Comfy job ${input.comfyJobId} was not found`);
        if (job.task_id !== input.taskId) {
          throw new Error(`Comfy job ${input.comfyJobId} belongs to task ${job.task_id}, not ${input.taskId}`);
        }
      }
      if (input.idempotencyKey) {
        const existing = this.database.prepare('SELECT * FROM results WHERE idempotency_key = ?').get(input.idempotencyKey) as ResultRow | undefined;
        if (existing) {
          if (
            existing.task_id !== input.taskId || existing.comfy_job_id !== (input.comfyJobId ?? null) ||
            existing.asset_id !== (input.assetId ?? null) || existing.output_key !== (input.outputKey ?? null) ||
            existing.status !== input.status || !sameJson(existing.snapshot_json, snapshotJson)
          ) {
            throw new Error(`Result idempotency conflict for key ${input.idempotencyKey}`);
          }
          return existing.id;
        }
      }
      if (input.outputKey) {
        const existing = this.database.prepare('SELECT * FROM results WHERE task_id = ? AND output_key = ?').get(input.taskId, input.outputKey) as ResultRow | undefined;
        if (existing) return existing.id;
      }
      const sameId = this.database.prepare('SELECT id FROM results WHERE id = ?').get(id) as { id: string } | undefined;
      if (sameId) throw new Error(`Result ${id} already exists`);
      this.database.prepare(`
        INSERT INTO results
          (id, task_id, comfy_job_id, asset_id, output_key, idempotency_key, status, snapshot_json, created_at)
        VALUES (@id, @taskId, @comfyJobId, @assetId, @outputKey, @idempotencyKey, @status, @snapshotJson, @createdAt)
      `).run({ id, taskId: input.taskId, comfyJobId: input.comfyJobId ?? null, assetId: input.assetId ?? null, outputKey: input.outputKey ?? null, idempotencyKey: input.idempotencyKey ?? null, status: input.status, snapshotJson, createdAt });
      return id;
    })();
    const result = this.findResultById(resultId);
    if (!result) throw new Error(`Result ${resultId} was not created`);
    return result;
  }

  public addResult(input: CreateResultInput): ResultRecord {
    return this.createResult(input);
  }

  public findResultById(id: string): ResultRecord | undefined {
    const row = this.database.prepare('SELECT * FROM results WHERE id = ?').get(id) as ResultRow | undefined;
    return row ? toResult(row) : undefined;
  }

  public findResultByIdempotencyKey(key: string): ResultRecord | undefined {
    const row = this.database.prepare('SELECT * FROM results WHERE idempotency_key = ?').get(key) as ResultRow | undefined;
    return row ? toResult(row) : undefined;
  }

  public listResults(taskId: string): ResultRecord[] {
    return (this.database.prepare('SELECT * FROM results WHERE task_id = ? ORDER BY created_at, id').all(taskId) as ResultRow[]).map(toResult);
  }

  public updateResultStatus(id: string, status: ResultStatus): ResultRecord {
    assertResultStatus(status);
    const row = this.database.prepare('SELECT * FROM results WHERE id = ?').get(id) as ResultRow | undefined;
    if (!row) throw new Error(`Result ${id} was not found`);
    assertResultStatus(row.status);
    if (row.status !== status && !comfyTransitions[row.status].includes(status)) {
      throw new Error(`Invalid result status transition from ${row.status} to ${status}`);
    }
    this.database.prepare('UPDATE results SET status = ? WHERE id = ?').run(status, id);
    return this.findResultById(id) as ResultRecord;
  }

  public findResultByOutputKey(taskId: string, outputKey: string): ResultRecord | undefined {
    const row = this.database.prepare('SELECT * FROM results WHERE task_id = ? AND output_key = ?').get(taskId, outputKey) as ResultRow | undefined;
    return row ? toResult(row) : undefined;
  }

  private validateRecipeInput(input: RenderRecipeInput): RenderRecipeInput & { snapshotJson: string; createdAt: string } {
    assertNonEmpty(input.inputKind, 'inputKind');
    assertNonNegativeInteger(input.position, 'position');
    const references = [input.assetId, input.wardrobeItemVersionId, input.outfitVersionId].filter((value) => value !== null && value !== undefined);
    if (references.length > 1) throw new Error('A recipe input may reference only one persisted source');
    const snapshotJson = encodeJson(input.snapshot, 'recipe input snapshot');
    const createdAt = input.createdAt ?? utcNow();
    assertUtcIso(createdAt, 'createdAt');
    return { ...input, snapshotJson, createdAt };
  }
}

const comfyTransitions: Record<ComfyJobStatus, readonly ComfyJobStatus[]> = {
  pending: ['pending', 'queued', 'running', 'succeeded', 'failed', 'cancelled'],
  queued: ['queued', 'running', 'succeeded', 'failed', 'cancelled', 'completed'],
  running: ['running', 'succeeded', 'failed', 'cancelled', 'completed'],
  succeeded: ['succeeded'],
  failed: ['failed'],
  cancelled: ['cancelled'],
  completed: ['completed'],
};

function assertComfyStatus(value: string): asserts value is ComfyJobStatus {
  if (!Object.hasOwn(comfyTransitions, value)) throw new Error(`Unknown Comfy job status: ${value}`);
}

function assertResultStatus(value: string): asserts value is ResultStatus {
  if (!Object.hasOwn(comfyTransitions, value)) throw new Error(`Unknown result status: ${value}`);
}
