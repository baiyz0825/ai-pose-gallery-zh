import assert from 'node:assert/strict'
import test from 'node:test'
import { DEFAULT_API_CONFIG, mergeStoredConfig } from '../src/store/studioConfig'

test('business render mode is the default and legacy config cannot opt into direct mode implicitly', () => {
  assert.equal(DEFAULT_API_CONFIG.comfyuiParams.renderMode, 'business')
  assert.equal(mergeStoredConfig({ comfyuiParams: {} }).comfyuiParams.renderMode, 'business')
})

test('an explicitly stored direct render mode is preserved for deliberate offline use', () => {
  assert.equal(mergeStoredConfig({ comfyuiParams: { renderMode: 'direct' } }).comfyuiParams.renderMode, 'direct')
  assert.equal(mergeStoredConfig({ comfyuiParams: { renderMode: 'unexpected' } }).comfyuiParams.renderMode, 'business')
})
