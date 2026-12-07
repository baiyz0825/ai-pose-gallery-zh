import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeRgbaPng, encodeRgbaPng, normalizeCutoutPng } from '../src/assets/pngNormalizer.js';

test('normalizeCutoutPng crops large transparent borders and centers the foreground with padding', () => {
  const w = 100;
  const h = 100;
  const rgba = new Uint8Array(w * h * 4);
  // Draw an off-center 20x30 opaque rectangle at (50..69, 40..69)
  for (let y = 40; y < 70; y += 1) {
    for (let x = 50; x < 70; x += 1) {
      const idx = (y * w + x) * 4;
      rgba[idx] = 180;
      rgba[idx + 1] = 120;
      rgba[idx + 2] = 90;
      rgba[idx + 3] = 255;
    }
  }
  const inputPng = encodeRgbaPng(w, h, rgba);
  const normalizedPng = normalizeCutoutPng(inputPng, { paddingRatio: 0.1 });
  const decoded = decodeRgbaPng(normalizedPng);

  assert.ok(decoded);
  // cropW=20, cropH=30 -> pad=max(4, round(30*0.1))=4 -> outW=28, outH=38
  assert.equal(decoded.width, 28);
  assert.equal(decoded.height, 38);
  // Top-left corner (0,0) should be transparent
  assert.equal(decoded.rgba[3], 0);
  // Foreground pixel at (4,4) should retain color and alpha=255
  const fgIdx = (4 * decoded.width + 4) * 4;
  assert.equal(decoded.rgba[fgIdx], 180);
  assert.equal(decoded.rgba[fgIdx + 1], 120);
  assert.equal(decoded.rgba[fgIdx + 2], 90);
  assert.equal(decoded.rgba[fgIdx + 3], 255);
});

test('normalizeCutoutPng returns original bytes on invalid or fully transparent input', () => {
  const garbage = new Uint8Array([1, 2, 3, 4]);
  assert.equal(normalizeCutoutPng(garbage), garbage);

  const emptyPng = encodeRgbaPng(16, 16, new Uint8Array(16 * 16 * 4));
  assert.equal(normalizeCutoutPng(emptyPng), emptyPng);
});
