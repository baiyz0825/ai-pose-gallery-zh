import assert from 'node:assert/strict';
import test from 'node:test';
import { readRuntimeConfig } from '../src/main.js';

test('runtime config uses business defaults', () => {
  assert.deepEqual(readRuntimeConfig({}), {
    host: '0.0.0.0',
    port: 8787,
    databasePath: '/data/business.sqlite',
    assetsRoot: '/data/assets',
  });
});

test('runtime config reads business environment values', () => {
  assert.deepEqual(readRuntimeConfig({
    BUSINESS_HOST: '127.0.0.1',
    BUSINESS_PORT: '9000',
    BUSINESS_DB_PATH: '/tmp/business.sqlite',
    BUSINESS_ASSETS_ROOT: '/tmp/assets',
  }), {
    host: '127.0.0.1',
    port: 9000,
    databasePath: '/tmp/business.sqlite',
    assetsRoot: '/tmp/assets',
  });
});
