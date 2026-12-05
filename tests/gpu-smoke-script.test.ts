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
  assert.match(script, /REQUIRED_UNET_NAME/);
  assert.match(script, /UNETLoader|UnetLoaderGGUF/);
  assert.match(script, /object_info\/\$MODEL_LOADER_CLASS/);
  assert.match(script, /workflow model.*ComfyUI|cannot verify workflow model/i);
  assert.match(script, /exit 2/);
  const systemStatsIndex = script.indexOf('$COMFYUI_ORIGIN/system_stats');
  const objectInfoIndex = script.indexOf('$COMFYUI_ORIGIN/object_info/$MODEL_LOADER_CLASS');
  assert.ok(systemStatsIndex >= 0, 'smoke script must check /system_stats');
  assert.ok(objectInfoIndex > systemStatsIndex, 'UNET model preflight must follow /system_stats');
  const recipeIndex = script.indexOf('$BUSINESS_API_ORIGIN/api/render/recipes');
  assert.ok(recipeIndex > objectInfoIndex, 'UNET model preflight must complete before recipe submission');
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

test('model preflight follows the first workflow loader and preserves model consistency', () => {
  const script = readFileSync(scriptPath, 'utf8');
  const defaultWorkflow = JSON.parse(readFileSync(resolve('src/workflows/qwen_image_edit_2509_3img.api.json'), 'utf8'));
  const ggufWorkflow = JSON.parse(readFileSync(resolve('src/workflows/qwen_image_edit_2509_3img_gguf.api.json'), 'utf8'));

  assert.equal(defaultWorkflow['4'].class_type, 'UNETLoader');
  assert.equal(ggufWorkflow['4'].class_type, 'UnetLoaderGGUF');
  assert.equal(ggufWorkflow['4'].inputs.unet_name, 'Qwen-Image-Edit-2509-Q4_K_M.gguf');
  for (const loader of ['UNETLoader', 'UnetLoaderGGUF', 'UnetLoaderGGUFAdvanced']) {
    assert.match(script, new RegExp(loader), `script must support ${loader}`);
  }
  assert.match(script, /class_type[\s\S]*unet_name|unet_name[\s\S]*class_type/);
  assert.match(script, /object_info\/\$MODEL_LOADER_CLASS/);
  assert.match(script, /WORKFLOW_UNET_NAME|workflow.*unet_name|unet_name.*workflow/i);
  assert.match(script, /REQUIRED_UNET_NAME/);
  assert.match(script, /REQUIRED_UNET_NAME=\$\{REQUIRED_UNET_NAME:-\}/);
  assert.doesNotMatch(script, /fallback|auto.?install|download.*model/i);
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
