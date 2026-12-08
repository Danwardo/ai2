// Run with: node --experimental-strip-types --test tests/prompts.test.mjs   (no API key or packages needed)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { originalBrief } from '../services/originalEngine.ts';
import { finalImage } from '../services/modelResponse.ts';

const product = { source: 'data:image/jpeg;base64,AA==', aspectRatio: '3:2' };

test('first photo: plain background swap that keeps the real photograph', () => {
  const { systemInstruction, text } = originalBrief('a walled cottage garden', undefined, product);
  assert.match(systemInstruction, /Keep the camera/);
  assert.match(text, /^Replace only the background of this photograph with this setting: a walled cottage garden/);
  assert.match(text, /Keep the furniture, its size, position and crop/);
  assert.match(text, /Do not change any other part of the photograph\.$/);
});

test('batch photos: matched to the approved scene, nothing copied from it', () => {
  const { text } = originalBrief('ignored', { viewpoint: 'any', instructions: 'walled garden' }, product);
  assert.match(text, /empty view of the location/);
  assert.match(text, /keeps image 1's composition/);
  assert.match(text, /seen from image 1's own camera position and angle/);
  assert.match(text, /neighbouring part of the same garden/);
  assert.match(text, /Setting notes: walled garden/);
  const fixed = originalBrief('x', { viewpoint: '', instructions: '' }, product).text;
  assert.doesNotMatch(fixed, /neighbouring|Setting notes/);
});

test('no aesthetic or looks-to-avoid wording that pushes an HDR/stock look', () => {
  for (const ref of [undefined, { viewpoint: 'v', instructions: 'i' }, { viewpoint: '', inspiration: true, instructions: 'i' }]) {
    const { systemInstruction, text } = originalBrief('garden', ref, product);
    const all = systemInstruction + text;
    assert.doesNotMatch(all, /photorealistic|4K|high-resolution|professional|lifestyle|golden glow|lush|vibrant|stunning|HDR|haze|bloom/i);
  }
});

test('requested angle is the only allowed change', () => {
  const { text } = originalBrief('garden', undefined, { ...product, orientation: 'seen from the left' });
  assert.match(text, /Requested change to the furniture: seen from the left/);
  assert.doesNotMatch(text, /size, position and crop/);
});

test('final image is the last non-thought image', () => {
  const img = d => ({ inlineData: { data: d, mimeType: 'image/png' } });
  assert.equal(finalImage({ candidates: [{ content: { parts: [{ ...img('draft1'), thought: true }, { text: 'hi' }, img('final')] } }] }).data, 'final');
  assert.equal(finalImage({ candidates: [{ content: { parts: [{ ...img('a'), thought: true }, { ...img('b'), thought: true }] } }] }).data, 'b');
  assert.equal(finalImage({ candidates: [] }), undefined);
});

import { generateOriginal, describeScene } from '../services/originalGenerate.ts';

function fakeClient(fail = {}) {
  const calls = [];
  return { calls, models: { async generateContent(req) {
    calls.push(req);
    if (fail[req.model]) throw Object.assign(new Error('model not found'), { status: fail[req.model] });
    return { candidates: [{ content: { parts: [
      { thought: true, inlineData: { data: 'draft', mimeType: 'image/jpeg' } },
      { inlineData: { data: 'final', mimeType: 'image/jpeg' } }] } }] };
  } } };
}
const scene = 'data:image/jpeg;base64,U0NFTkU=';

test('request: product photo first, scene second, one call, Pro at 2K', async () => {
  const client = fakeClient();
  const out = await generateOriginal(client, { engine: 'original', description: 'garden', imageSize: '2K', aspectRatio: '3:2',
    furniture: product, reference: { source: scene, viewpoint: 'n', instructions: 'garden' } });
  assert.equal(client.calls.length, 1);
  const [req] = client.calls;
  assert.equal(req.model, 'gemini-3-pro-image');
  assert.deepEqual(req.config.imageConfig, { aspectRatio: '3:2', imageSize: '2K' });
  assert.equal(req.contents.parts[0].inlineData.data, 'AA==');
  assert.equal(req.contents.parts[1].inlineData.data, 'U0NFTkU=');
  assert.equal(req.contents.parts[1].inlineData.mimeType, 'image/jpeg');
  assert.match(req.contents.parts[2].text, /empty view of the location/);
  assert.equal(out.image.data, 'final');
});

test('request: falls back only when a model is unavailable', async () => {
  const client = fakeClient({ 'gemini-3-pro-image': 404 });
  const out = await generateOriginal(client, { engine: 'original', description: 'g', imageSize: '2K', aspectRatio: '3:2', furniture: product });
  assert.equal(out.model, 'gemini-3-pro-image-preview');
  const quota = fakeClient({ 'gemini-3-pro-image': 429 });
  await assert.rejects(generateOriginal(quota, { engine: 'original', description: 'g', imageSize: '2K', aspectRatio: '3:2', furniture: product }));
  assert.equal(quota.calls.length, 1);
  const fast = fakeClient();
  assert.equal((await generateOriginal(fast, { engine: 'hybrid', description: 'g', imageSize: '2K', aspectRatio: '3:2', furniture: product })).model, 'gemini-nano-banana-2.1');
});

test('shared scene travels as words, and each photo builds it for its own camera', async () => {
  const { text } = originalBrief('A rose arch behind the set, foxgloves to the right.', undefined, product);
  assert.match(text, /this setting: A rose arch/);
  assert.match(text, /own camera position, height and angle/);
  const client = { calls: [], models: { async generateContent(req) { this.calls = this.calls || []; client.calls.push(req); return { text: ' A lawn. ' }; } } };
  assert.equal(await describeScene(client, scene), 'A lawn.');
  assert.equal(client.calls[0].model, 'gemini-4-hydrogen');
  assert.match(client.calls[0].config.systemInstruction, /Ignore the furniture and the lighting/);
});

import { buildKeep, correlation, ALIGNMENT_THRESHOLD } from '../services/maskLogic.ts';

// 10x10 photo: rows 0-3 hedge (to replace), rows 4-9 lawn, furniture block in the middle.
function photo() {
  const w = 10, h = 10, n = w * h;
  const furniture = new Uint8Array(n), ground = new Uint8Array(n), seg = new Uint8Array(n);
  for (let y = 4; y < h; y++) for (let x = 0; x < w; x++) ground[y * w + x] = 1;
  for (let y = 2; y < 7; y++) for (let x = 3; x < 7; x++) furniture[y * w + x] = 255;
  return { w, h, furniture, ground, seg };
}

test('keep: furniture and the lawn it stands on stay real; the hedge is replaced', () => {
  const { w, h, furniture, ground, seg } = photo();
  const keep = buildKeep(w, h, furniture, ground, seg);
  assert.equal(keep[0], 0);                 // hedge, top-left
  assert.equal(keep[2 * w + 4], 255);       // chair back rising into the hedge
  assert.equal(keep[9 * w + 0], 255);       // lawn
  assert.equal(keep[5 * w + 9], 255);       // lawn at the side
});

test('keep: grass not connected to the lawn (a bank in the backdrop) is replaced', () => {
  const { w, h, furniture, ground, seg } = photo();
  for (let x = 0; x < 3; x++) ground[0 * w + x] = 1;   // a strip of grass up in the hedge
  const keep = buildKeep(w, h, furniture, ground, seg);
  assert.equal(keep[1], 0);
});

test('keep: small enclosed specks inside the lawn are kept, not filled with garden', () => {
  const { w, h, furniture, ground, seg } = photo();
  ground[8 * w + 1] = 0;                    // one mislabelled pixel in the lawn
  assert.equal(buildKeep(w, h, furniture, ground, seg)[8 * w + 1], 255);
});

test('keep: with real ground off, only the furniture is kept', () => {
  const { w, h, furniture, ground, seg } = photo();
  const keep = buildKeep(w, h, furniture, ground, seg, false);
  assert.equal(keep[9 * w + 0], 0);
  assert.equal(keep[5 * w + 4], 255);
});

test('alignment: unchanged keep area passes, a moved photo fails', () => {
  const n = 400, a = new Float32Array(n), shifted = new Float32Array(n), mask = new Uint8Array(n).fill(1);
  for (let i = 0; i < n; i++) a[i] = 128 + 100 * Math.sin(i * 0.37) * Math.cos(i * 0.11);
  for (let i = 0; i < n; i++) shifted[i] = a[(i + 37) % n];
  const relit = Array.from(a, v => v * 0.8 + 20);   // the model nudging brightness is fine
  assert.ok(correlation(a, relit, mask) > 0.99);
  assert.ok(correlation(a, shifted, mask) < ALIGNMENT_THRESHOLD);
});

test('fill request: the model is only asked to paint the grey area', () => {
  const { text, systemInstruction } = originalBrief('A walled garden.', undefined, { ...product, fill: true });
  assert.equal(systemInstruction, undefined);
  assert.match(text, /Fill only the grey area with this setting: A walled garden\./);
  assert.match(text, /Do not move, resize, redraw or re-frame anything/);
  assert.doesNotMatch(text, /photorealistic|4K|lush|stunning/i);
});

test('refresh request: model recreates the ground from the real one and replaces the background', () => {
  const { text } = originalBrief('A walled garden.', undefined, { ...product, refreshGround: true });
  assert.match(text, /^Edit this real photograph\./);
  assert.match(text, /well-kept version of the same kind of surface/);
  assert.match(text, /shadows in the same places/);
  assert.match(text, /Replace everything behind the furniture with this setting: A walled garden\./);
  assert.match(text, /Keep the framing exactly/);
  assert.match(text, /keep it cut off in exactly the same place/);
  assert.match(text, /Relight the furniture for the new setting/);
  assert.match(text, /Keep the direction of the light/);
});
