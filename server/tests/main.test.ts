import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { readRuntimeConfig } from '../src/main.js';

test('runtime config uses business defaults', () => {
  assert.deepEqual(readRuntimeConfig({}), {
    host: '0.0.0.0',
    port: 8787,
    databasePath: '/data/business.sqlite',
    assetsRoot: '/data/assets',
    comfyuiUrl: 'http://127.0.0.1:8188',
  });
});

test('compose uses one ComfyUI default and resolves host gateway', async () => {
  const compose = await readFile(path.resolve(process.cwd(), '../docker-compose.yml'), 'utf8');
  assert.match(compose, /COMFYUI_URL:\s*\$\{COMFYUI_URL:-http:\/\/host\.docker\.internal:8188\}/g);
  assert.doesNotMatch(compose, /COMFYUI_URL:\s*\$\{COMFYUI_URL:-http:\/\/host\.docker\.internal:8000\}/);
  assert.match(compose, /host\.docker\.internal:host-gateway/);
});

test('runtime config reads business environment values', () => {
  assert.deepEqual(readRuntimeConfig({
    BUSINESS_HOST: '127.0.0.1',
    BUSINESS_PORT: '9000',
    BUSINESS_DB_PATH: '/tmp/business.sqlite',
    BUSINESS_ASSETS_ROOT: '/tmp/assets',
    COMFYUI_URL: 'http://comfy:8188',
    COMFYUI_API_KEY: 'runtime-secret',
  }), {
    host: '127.0.0.1',
    port: 9000,
    databasePath: '/tmp/business.sqlite',
    assetsRoot: '/tmp/assets',
    comfyuiUrl: 'http://comfy:8188',
    comfyuiApiKey: 'runtime-secret',
  });
});
