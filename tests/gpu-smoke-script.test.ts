import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';

const scriptPath = resolve('scripts/gpu-render-smoke.sh');

test('GPU smoke script exposes the repeatable HTTP acceptance contract', () => {
  assert.equal(existsSync(scriptPath), true, 'scripts/gpu-render-smoke.sh must exist');
  const script = readFileSync(scriptPath, 'utf8');

  assert.match(script, /^#!\/bin\/sh\n/);
  assert.match(script, /BUSINESS_API_ORIGIN/);
  assert.match(script, /COMFYUI_ORIGIN/);
  assert.match(script, /CONFIGURATION_REQUIRED/);
  assert.doesNotMatch(script, /COMFYUI_ORIGIN:-http:\/\/127\.0\.0\.1:8188/);
  for (const variable of ['WARDROBE_ASSET_ID', 'PORTRAIT_ASSET_ID', 'POSE_ASSET_ID', 'WORKFLOW_JSON_FILE', 'PROMPT']) {
    assert.match(script, new RegExp(variable));
  }
  assert.match(script, /system_stats/);
  assert.match(script, /healthz/);
  assert.match(script, /Idempotency-Key/);
  assert.match(script, /api\/render\/recipes/);
  assert.match(script, /api\/render\/tasks/);
  assert.match(script, /reconcile/);
  assert.match(script, /api\/assets\/.*\/content/);
  assert.match(script, /unknown_submission/);
  assert.match(script, /promptId/);
  assert.match(script, /jq/);
  assert.match(script, /Authorization|authorization/);
  assert.match(script, /API.?key|api.?key/i);
  assert.match(script, /BLOCKED/);
  assert.match(script, /FAIL/);
  assert.match(script, /succeeded/);
  assert.match(script, /results/);
  assert.match(script, /task_body=.*inputs:\s*\[/s, 'task inputs must use the server array contract');

  assert.doesNotMatch(script, /external.*workflow|workflow.*interpreter/i);
  assert.doesNotMatch(script, /COMFYUI_API_KEY|BUSINESS_API_KEY/);
});

test('acceptance runbook documents prerequisites, recovery, and explicit blocked GPU semantics', () => {
  const runbook = readFileSync(resolve('docs/comfyui-render-acceptance.md'), 'utf8');
  for (const phrase of [
    'Qwen Image Edit 2509',
    '/system_stats',
    'BUSINESS_API_ORIGIN',
    'Idempotency-Key',
    '/prompt',
    '/history',
    '/queue',
    '/view',
    'generated',
    'unknown_submission',
    'reconcile',
    'BLOCKED',
    'API key',
  ]) assert.match(runbook, new RegExp(phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'));
  assert.match(runbook, /无 GPU|没有 GPU|GPU.*BLOCKED/i);
  assert.match(runbook, /inputs["']?\s*:\s*\[/i, 'runbook task example must use an inputs array');
  assert.match(runbook, /不.*PASS|不得.*PASS|不能.*PASS/i);
});
