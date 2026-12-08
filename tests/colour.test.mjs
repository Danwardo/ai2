// Run with: node --experimental-strip-types --test tests/colour.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { transferLight, cleanEdges, gradeStats, gradeParams, applyGrade, DEFAULT_STAGE_SETTINGS } from '../services/colourLogic.ts';

const px = (...v) => new Uint8ClampedArray(v);

test('colour cast: real furniture takes the light of the model furniture, detail kept', () => {
  // Two pixels of real wood, a light and a dark grain line, under the same smooth light.
  const real = px(200, 150, 100, 255, 120, 90, 60, 255);
  const blurReal = px(160, 120, 80, 255, 160, 120, 80, 255);
  // The model lit the same area warmer and darker (evening shade).
  const blurModel = px(140, 100, 55, 255, 140, 100, 55, 255);
  transferLight(real, blurReal, blurModel, { colourCast: 100, warmth: 0, brightness: 0 });
  assert.ok(real[0] < 200 && real[2] < 100);          // darker and warmer
  assert.ok(real[0] - real[4] > 50);                   // grain contrast kept
});

test('colour cast: strength 0 leaves the furniture exactly as photographed', () => {
  const real = px(200, 150, 100, 255);
  transferLight(real, px(160, 120, 80, 255), px(60, 200, 40, 255), { colourCast: 0, warmth: 0, brightness: 0 });
  assert.deepEqual([...real], [200, 150, 100, 255]);
});

test('colour cast: transparent pixels are untouched and gains are limited', () => {
  const real = px(10, 10, 10, 0, 100, 100, 100, 255);
  transferLight(real, px(0, 0, 0, 0, 100, 100, 100, 255), px(255, 255, 255, 0, 255, 0, 255, 255), { colourCast: 100, warmth: 0, brightness: 0 });
  assert.deepEqual([...real.slice(0, 4)], [10, 10, 10, 0]);
  assert.ok(real[4] <= 220 && real[5] >= 40);          // clamped, never blown out or crushed
});

test('edges: soft fringe is choked and recoloured, solid furniture untouched', () => {
  const rgba = px(90, 140, 60, 128, 200, 150, 100, 255);   // greenish fringe pixel, solid wood pixel
  cleanEdges(rgba, px(170, 125, 85, 255, 170, 125, 85, 255), 100);
  assert.ok(rgba[3] < 128);
  assert.ok(rgba[0] > 90 && rgba[1] < 140);              // pulled towards wood colour
  assert.deepEqual([...rgba.slice(4)], [200, 150, 100, 255]);
});

test('batch grade: a pink, oversaturated photo moves towards the reference; strength 0 does nothing', () => {
  const reference = gradeStats(px(120, 130, 110, 255, 60, 90, 50, 255, 200, 190, 170, 255));
  const pink = px(150, 125, 120, 255, 95, 80, 70, 255, 235, 180, 175, 255);
  const before = gradeStats(pink);
  const copy = pink.slice();
  applyGrade(copy, before, gradeParams(before, reference, 0));
  assert.ok([...copy].every((v, i) => Math.abs(v - pink[i]) <= 1));
  applyGrade(pink, before, gradeParams(before, reference, 100));
  const after = gradeStats(pink);
  assert.ok(Math.abs(after.cr - reference.cr) < Math.abs(before.cr - reference.cr));
});

test('defaults are sensible', () => {
  assert.equal(DEFAULT_STAGE_SETTINGS.colourCast, 85);
  assert.equal(DEFAULT_STAGE_SETTINGS.contactShadow, 0);
});
