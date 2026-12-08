import assert from 'node:assert/strict'
import test from 'node:test'
import {
  DEFAULT_MAX_UPLOAD_BYTES,
  DEFAULT_MAX_UPLOAD_DIMENSION,
  MAX_RAW_UPLOAD_BYTES,
  normalizeFilenameExtension,
  normalizeImageForUpload,
} from '../src/lib/imageUpload'

test('normalizeFilenameExtension aligns extensions cleanly with detected MIME', () => {
  assert.equal(normalizeFilenameExtension('IMG_0012.HEIC', 'image/jpeg'), 'IMG_0012.jpg')
  assert.equal(normalizeFilenameExtension('shot.jpeg', 'image/jpeg'), 'shot.jpg')
  assert.equal(normalizeFilenameExtension('cutout.JPG', 'image/png'), 'cutout.png')
  assert.equal(normalizeFilenameExtension('look.avif', 'image/webp'), 'look.webp')
  assert.equal(normalizeFilenameExtension('   ', 'image/png'), 'image.png')
})

test('normalizeImageForUpload preserves valid blob and normalizes extension in non-DOM test mode', async () => {
  const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
  const blob = new Blob([bytes], { type: 'image/png' })
  const res = await normalizeImageForUpload(blob, { filename: 'dress.JPG' })
  assert.equal(res.filename, 'dress.png')
  assert.equal(res.converted, false)
  assert.equal(res.blob.size, bytes.length)
  assert.equal(res.originalBytes, bytes.length)
  assert.equal(res.finalBytes, bytes.length)
  assert.equal(DEFAULT_MAX_UPLOAD_DIMENSION, 2560)
  assert.equal(DEFAULT_MAX_UPLOAD_BYTES, 8 * 1024 * 1024)
  assert.equal(MAX_RAW_UPLOAD_BYTES, 50 * 1024 * 1024)
})
