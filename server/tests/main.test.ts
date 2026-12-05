import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { readRuntimeConfig } from '../src/main.js';

test('runtime config leaves ComfyUI explicitly unconfigured by default', () => {
  assert.deepEqual(readRuntimeConfig({}), {
    host: '0.0.0.0',
    port: 8787,
    databasePath: '/data/business.sqlite',
    assetsRoot: '/data/assets',
  });
});

test('compose runs one app service against the existing ComfyUI network', async () => {
  const compose = await readFile(path.resolve(process.cwd(), '../docker-compose.yml'), 'utf8');
  assert.match(compose, /services:\s*\n\s+pose-gallery:/);
  assert.match(compose, /COMFYUI_URL:\s*\$\{COMFYUI_URL:-http:\/\/comfyui:8188\}/);
  assert.match(compose, /container_name:\s*pose-gallery/);
  assert.match(compose, /- \.\/ai-pose-gallery\/data:\/data/);
  assert.match(compose, /external:\s+true/);
  assert.doesNotMatch(compose.split('\nnetworks:', 1)[0], /^\s+comfyui:/m);
});

test('runtime config reads business environment values', () => {
  assert.deepEqual(readRuntimeConfig({
    BUSINESS_HOST: '127.0.0.1',
    BUSINESS_PORT: '9000',
    BUSINESS_DB_PATH: '/tmp/business.sqlite',
    BUSINESS_ASSETS_ROOT: '/tmp/assets',
    BUSINESS_CATALOG_ROOT: '/tmp/catalog',
    COMFYUI_URL: 'http://comfy:8188',
    COMFYUI_API_KEY: 'runtime-secret',
  }), {
    host: '127.0.0.1',
    port: 9000,
    databasePath: '/tmp/business.sqlite',
    assetsRoot: '/tmp/assets',
    catalogRoot: '/tmp/catalog',
    comfyuiUrl: 'http://comfy:8188',
    comfyuiApiKey: 'runtime-secret',
  });
});
