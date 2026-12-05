import assert from 'node:assert/strict';
import test from 'node:test';
import { createDatabase } from '../src/db/database.js';
import {
  RenderTasksRepository,
  type TaskStatus,
} from '../src/db/repositories/renderTasksRepository.js';

function repository(): { database: ReturnType<typeof createDatabase>; render: RenderTasksRepository } {
  const database = createDatabase(':memory:');
  return { database, render: new RenderTasksRepository(database) };
}

const recipeInput = {
  inputKind: 'reference',
  position: 0,
  snapshot: { assetId: 'asset-1', metadata: { label: 'coat' } },
};

function createRecipe(render: RenderTasksRepository) {
  return render.createRecipe({
    name: 'outfit-render',
    version: 1,
    recipe: { workflow: 'qwen', steps: ['compose'] },
    snapshot: { source: 'wardrobe', version: 1 },
    inputs: [recipeInput],
  });
}

test('persists immutable recipe snapshots and ordered inputs with isolated parsed values', () => {
  const { database, render } = repository();
  try {
    const source = { workflow: 'qwen', nested: { seed: 7 } };
    const created = render.createRecipe({
      name: 'immutable',
      version: 1,
      recipe: source,
      snapshot: { source: 'test' },
      inputs: [recipeInput, { inputKind: 'pose', position: 1, snapshot: ['front'] }],
    });
    source.nested.seed = 99;
    (created.recipe as { nested: { seed: number } }).nested.seed = 88;

    const found = render.findRecipeById(created.id);
    assert.equal((found?.recipe as { nested: { seed: number } }).nested.seed, 7);
    assert.notEqual(found?.recipe, created.recipe);
    assert.deepEqual(render.listRecipeInputs(created.id).map((input) => input.position), [0, 1]);
    assert.deepEqual(render.listRecipeInputs(created.id)[0]?.snapshot, recipeInput.snapshot);
  } finally {
    database.close();
  }
});

test('rejects recipe version conflicts and rolls back recipe plus inputs as one transaction', () => {
  const { database, render } = repository();
  try {
    createRecipe(render);
    assert.throws(
      () => render.createRecipe({ name: 'outfit-render', version: 1, recipe: {}, snapshot: {}, inputs: [] }),
      /recipe.*version|unique/i,
    );
    assert.throws(
      () =>
        render.createRecipe({
          name: 'rolled-back',
          version: 1,
          recipe: {},
          snapshot: {},
          inputs: [recipeInput, { inputKind: 'duplicate', position: 0, snapshot: {} }],
        }),
      /position|unique/i,
    );
    assert.equal((database.prepare("SELECT COUNT(*) AS count FROM render_recipes WHERE name = 'rolled-back'").get() as { count: number }).count, 0);
    assert.equal((database.prepare('SELECT COUNT(*) AS count FROM render_recipe_inputs').get() as { count: number }).count, 1);
  } finally {
    database.close();
  }
});

test('makes task creation idempotent and rejects a conflicting payload for the same key', () => {
  const { database, render } = repository();
  try {
    const first = render.createTask({ kind: 'render', status: 'pending', idempotencyKey: 'request-1', snapshot: { recipeId: 'recipe-1' } });
    const repeated = render.createTask({ kind: 'render', status: 'pending', idempotencyKey: 'request-1', snapshot: { recipeId: 'recipe-1' } });
    assert.equal(repeated.id, first.id);
    assert.throws(
      () => render.createTask({ kind: 'render', status: 'pending', idempotencyKey: 'request-1', snapshot: { recipeId: 'recipe-2' } }),
      /idempotency|conflict/i,
    );
    assert.throws(
      () => render.createTask({ kind: 'render', status: 'pending', idempotencyKey: 'request-2', snapshot: { bad: Number.NaN } }),
      /JSON|finite|serializable/i,
    );
    assert.throws(
      () => render.createTask({ kind: 'render', status: 'queued', idempotencyKey: 'request-1', snapshot: { recipeId: 'recipe-1' } }),
      /idempotency|conflict/i,
    );
    const explicit = render.createTask({
      id: 'task-explicit-id',
      kind: 'render',
      status: 'pending',
      idempotencyKey: 'request-explicit-id',
      snapshot: { recipeId: 'recipe-1' },
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    assert.equal(explicit.id, 'task-explicit-id');
    assert.throws(
      () => render.createTask({
        id: 'task-different-id',
        kind: 'render',
        status: 'pending',
        idempotencyKey: 'request-explicit-id',
        snapshot: { recipeId: 'recipe-1' },
        createdAt: '2026-01-01T00:00:01.000Z',
      }),
      /idempotency|conflict/i,
    );
  } finally {
    database.close();
  }
});

test('reuses an existing task and job when a repeated idempotency insert races', () => {
  const { database, render } = repository();
  try {
    const first = render.createTaskWithComfyJob({
      task: { kind: 'render', status: 'pending', idempotencyKey: 'race-key', snapshot: { recipeId: 'recipe-1', requestFingerprint: 'same' } },
      job: { status: 'pending', workflow: { node: 1 }, snapshot: { requestFingerprint: 'same' } },
    });
    const repeated = render.createTaskWithComfyJob({
      task: { kind: 'render', status: 'pending', idempotencyKey: 'race-key', snapshot: { recipeId: 'recipe-1', requestFingerprint: 'same' } },
      job: { status: 'pending', workflow: { node: 1 }, snapshot: { requestFingerprint: 'same' } },
    });
    assert.equal(repeated.reused, true);
    assert.equal(repeated.task.id, first.task.id);
    assert.equal(repeated.job.id, first.job.id);
    assert.throws(() => render.createTaskWithComfyJob({
      task: { kind: 'render', status: 'pending', idempotencyKey: 'race-key', snapshot: { recipeId: 'recipe-2', requestFingerprint: 'different' } },
      job: { status: 'pending', workflow: { node: 2 }, snapshot: { requestFingerprint: 'different' } },
    }), /idempotency|conflict/i);
  } finally {
    database.close();
  }
});

test('returns one task and job for an idempotent task plus job creation', () => {
  const { database, render } = repository();
  try {
    const input = {
      task: { kind: 'render' as const, status: 'pending' as const, idempotencyKey: 'job-request-1', snapshot: { recipeId: 'recipe-1' } },
      job: { status: 'pending' as const, externalJobId: null, workflow: { graph: 'server' }, snapshot: { recipeId: 'recipe-1' } },
    };
    const first = render.createTaskWithComfyJob(input);
    const repeated = render.createTaskWithComfyJob(input);
    assert.equal(repeated.reused, true);
    assert.equal(repeated.task.id, first.task.id);
    assert.equal(repeated.job.id, first.job.id);
    assert.equal(render.listTasks().length, 1);
    assert.equal(render.listComfyJobs(first.task.id).length, 1);
  } finally {
    database.close();
  }
});

test('enforces task status transitions and preserves parsed snapshot isolation', () => {
  const { database, render } = repository();
  try {
    const task = render.createTask({ kind: 'render', status: 'pending', snapshot: { attempts: 0 } });
    assert.equal(render.updateTaskStatus(task.id, 'running').status, 'running');
    assert.equal(render.updateTaskStatus(task.id, 'succeeded').status, 'succeeded');
    assert.throws(() => render.updateTaskStatus(task.id, 'running'), /transition|status/i);
    const snapshot = render.findTaskById(task.id)?.snapshot as { attempts: number };
    snapshot.attempts = 10;
    assert.equal((render.findTaskById(task.id)?.snapshot as { attempts: number }).attempts, 0);
  } finally {
    database.close();
  }
});

test('rejects inherited status names at every render status entry point', () => {
  const { database, render } = repository();
  try {
    assert.throws(
      () => render.createTask({ kind: 'render', status: 'toString' as TaskStatus, snapshot: {} }),
      /unknown.*status/i,
    );
    const task = render.createTask({ kind: 'render', snapshot: {} });
    assert.throws(
      () => render.createComfyJob({
        taskId: task.id,
        externalJobId: 'comfy-inherited-status',
        status: 'constructor' as TaskStatus,
        workflow: {},
        snapshot: {},
      }),
      /unknown.*status/i,
    );
    const job = render.createComfyJob({
      taskId: task.id,
      externalJobId: 'comfy-valid-status',
      status: 'queued',
      workflow: {},
      snapshot: {},
    });
    assert.throws(
      () => render.createResult({
        taskId: task.id,
        comfyJobId: job.id,
        status: 'toString' as TaskStatus,
        snapshot: {},
      }),
      /unknown.*status/i,
    );
    assert.throws(() => render.updateTaskStatus(task.id, 'constructor' as TaskStatus), /unknown.*status/i);
    assert.throws(() => render.updateComfyJobStatus(job.id, 'toString' as TaskStatus), /unknown.*status/i);
    const result = render.createResult({ taskId: task.id, comfyJobId: job.id, status: 'succeeded', snapshot: {} });
    assert.throws(() => render.updateResultStatus(result.id, 'constructor' as TaskStatus), /unknown.*status/i);
  } finally {
    database.close();
  }
});

test('persists unique Comfy jobs and multiple idempotent result outputs', () => {
  const { database, render } = repository();
  try {
    const task = render.createTask({ kind: 'render', status: 'pending', snapshot: {} });
    const job = render.createComfyJob({
      taskId: task.id,
      externalJobId: 'comfy-42',
      status: 'queued',
      workflow: { node: 1 },
      snapshot: { recipeVersion: 1 },
    });
    assert.equal(render.findComfyJobByExternalId('comfy-42')?.id, job.id);
    assert.throws(
      () => render.createComfyJob({ taskId: task.id, externalJobId: 'comfy-42', status: 'queued', workflow: {}, snapshot: {} }),
      /external.*unique|unique|already/i,
    );

    const first = render.createResult({
      taskId: task.id,
      comfyJobId: job.id,
      outputKey: 'image-0',
      idempotencyKey: 'result-0',
      status: 'succeeded',
      snapshot: { assetId: 'asset-0', index: 0 },
    });
    const second = render.createResult({
      taskId: task.id,
      comfyJobId: job.id,
      outputKey: 'image-1',
      idempotencyKey: 'result-1',
      status: 'succeeded',
      snapshot: { assetId: 'asset-1', index: 1 },
    });
    assert.equal(render.createResult({ taskId: task.id, comfyJobId: job.id, outputKey: 'image-0', idempotencyKey: 'result-0', status: 'succeeded', snapshot: { assetId: 'asset-0', index: 0 } }).id, first.id);
    assert.equal(render.listResults(task.id).length, 2);
    assert.deepEqual(render.findResultById(second.id)?.snapshot, { assetId: 'asset-1', index: 1 });
    assert.equal(
      render.createResult({ taskId: task.id, outputKey: 'image-0', idempotencyKey: 'result-conflict', status: 'succeeded', snapshot: {} }).id,
      first.id,
    );
  } finally {
    database.close();
  }
});

test('rejects a result whose Comfy job belongs to another task', () => {
  const { database, render } = repository();
  try {
    const firstTask = render.createTask({ kind: 'render', snapshot: {} });
    const secondTask = render.createTask({ kind: 'render', snapshot: {} });
    const job = render.createComfyJob({
      taskId: firstTask.id,
      externalJobId: 'comfy-task-ownership',
      status: 'queued',
      workflow: {},
      snapshot: {},
    });
    assert.throws(
      () => render.createResult({ taskId: secondTask.id, comfyJobId: job.id, status: 'succeeded', snapshot: {} }),
      /task|comfy|mismatch|belong/i,
    );
  } finally {
    database.close();
  }
});

test('rejects cyclic, non-finite, and non-JSON snapshot values', () => {
  const { database, render } = repository();
  try {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    for (const snapshot of [cyclic, { value: Infinity }, { value: undefined }, { value: BigInt(1) }]) {
      assert.throws(
        () => render.createTask({ kind: 'render', snapshot }),
        /JSON|finite|serializable|cyclic/i,
      );
    }
  } finally {
    database.close();
  }
});

void (['pending', 'queued', 'running', 'succeeded', 'failed', 'cancelled'] satisfies TaskStatus[]);
