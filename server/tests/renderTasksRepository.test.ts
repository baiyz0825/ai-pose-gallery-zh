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
    assert.throws(
      () => render.createResult({ taskId: task.id, outputKey: 'image-0', idempotencyKey: 'result-conflict', status: 'succeeded', snapshot: {} }),
      /output|duplicate|unique/i,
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
