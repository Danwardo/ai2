// Run with: node --experimental-strip-types --test tests/registration.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { edgeStrength, findAlignment, scoreAt, ALIGN_THRESHOLD } from '../services/registration.ts';

// A synthetic "photo": slatted furniture shapes on a textured lawn, as a function of normalised position.
const scene = (u, v) => {
  const furniture = (u > 0.2 && u < 0.45 && v > 0.3 && v < 0.85) || (u > 0.55 && u < 0.9 && v > 0.25 && v < 0.8);
  const slats = Math.sin(u * 140) > 0 ? 40 : 0;
  const lawn = 90 + 20 * Math.sin(u * 37 + v * 23) * Math.cos(v * 41);
  return furniture ? 150 + slats : lawn;
};
const isFurniture = (u, v) => (u > 0.2 && u < 0.45 && v > 0.3 && v < 0.85) || (u > 0.55 && u < 0.9 && v > 0.25 && v < 0.8);

// Model image: the same scene zoomed out (scale) and shifted, then lightened as if relit.
function level(width, scale, shiftX, shiftY) {
  const height = Math.round(width * 2 / 3);
  const photo = new Float32Array(width * height), model = new Float32Array(width * height);
  const points = [];
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = y * width + x;
    photo[i] = scene(x / width, y / height);
    if (isFurniture(x / width, y / height)) points.push(i);
    // model(xm) = photo(x) where xm = scale*(x-c)+c+shift  =>  x = (xm-c-shift)/scale + c
    const px = (x - width / 2 - shiftX * width) / scale + width / 2;
    const py = (y - height / 2 - shiftY * width) / scale + height / 2;
    model[i] = scene(px / width, py / height) * 1.15 + 10;
  }
  return { width, height, photo: edgeStrength(photo, width, height), model: edgeStrength(model, width, height), points: Int32Array.from(points) };
}

test('recovers a zoom-out and shift like the model makes, and scores it as aligned', () => {
  const levels = [64, 128, 256].map(w => level(w, 0.88, 0.04, -0.02));
  const found = findAlignment(levels);
  assert.ok(Math.abs(found.scale - 0.88) < 0.02, `scale ${found.scale}`);
  assert.ok(Math.abs(found.shiftX - 0.04) < 0.01, `shiftX ${found.shiftX}`);
  assert.ok(Math.abs(found.shiftY + 0.02) < 0.01, `shiftY ${found.shiftY}`);
  assert.ok(found.score >= ALIGN_THRESHOLD, `score ${found.score}`);
  assert.ok(scoreAt(levels[2], 1, 0, 0) < found.score - 0.2);
});

test('an unchanged frame is found as no zoom and no shift', () => {
  const found = findAlignment([64, 128, 256].map(w => level(w, 1, 0, 0)));
  assert.ok(Math.abs(found.scale - 1) < 0.01 && Math.abs(found.shiftX) < 0.005 && Math.abs(found.shiftY) < 0.005);
});
