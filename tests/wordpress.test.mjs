import { test } from 'node:test';
import assert from 'node:assert/strict';

// The WordPress config the plugin's page passes in, with plain permalinks (?rest_route=).
globalThis.window = { SceneStudioWP: { rest: 'https://shop.example/?rest_route=/ottena-scene/v1/', nonce: 'n' } };
const { endpoint } = await import('../services/wordpress.ts');
const { originalRequest, restBody, describeSceneBody, isModelUnavailable } = await import('../services/originalGenerate.ts');
const { parseVariations } = await import('../services/sceneVariations.ts');

const photo = 'data:image/jpeg;base64,AA==';
const strip = 'data:image/jpeg;base64,U1RSSVA=';

test('endpoint: works with plain permalinks', () => {
  assert.equal(endpoint('products', { search: 'teak bench', page: 2, category: undefined }),
    'https://shop.example/?rest_route=/ottena-scene/v1/products&search=teak%20bench&page=2');
  assert.equal(endpoint('pending'), 'https://shop.example/?rest_route=/ottena-scene/v1/pending');
});

test('originalRequest: the same request the server sends, Pro first', () => {
  const r = originalRequest({ engine: 'original', description: 'walled garden', imageSize: '4K', aspectRatio: '3:2',
    furniture: { source: photo, refreshGround: true, padded: true, sceneImage: strip, aspectRatio: '3:2' } });
  assert.deepEqual(r.models, ['gemini-3-pro-image', 'gemini-3-pro-image-preview', 'gemini-nano-banana-2.1']);
  assert.equal(r.parts.length, 3, 'photo, garden strip, text');
  assert.equal(r.parts[1].inlineData.data, 'U1RSSVA=');
  assert.match(r.parts[2].text, /strip of the same garden/);
  assert.match(r.systemInstruction, /spatial lock|compositor/i);
  assert.deepEqual(r.imageConfig, { aspectRatio: '3:2', imageSize: '4K' });
  assert.deepEqual(originalRequest({ engine: 'hybrid', description: 'x', imageSize: '1K', aspectRatio: '1:1',
    furniture: { source: photo, refreshGround: true } }).models, ['gemini-nano-banana-2.1']);
});

test('restBody: Gemini REST format', () => {
  const body = restBody([{ text: 'hi' }], 'be precise', { imageConfig: { imageSize: '4K' } });
  assert.deepEqual(body, {
    contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
    systemInstruction: { parts: [{ text: 'be precise' }] },
    generationConfig: { imageConfig: { imageSize: '4K' } },
  });
  assert.equal('systemInstruction' in restBody([{ text: 'hi' }]), false);
  assert.equal(describeSceneBody(photo).contents[0].parts[0].inlineData.mimeType, 'image/jpeg');
});

test('isModelUnavailable: only a missing model moves on to the next', () => {
  assert.equal(isModelUnavailable({ status: 404, message: 'not found' }), true);
  assert.equal(isModelUnavailable({ status: 400, message: 'models/x is not found for API version' }), true);
  assert.equal(isModelUnavailable({ status: 400, message: 'Invalid image' }), false);
  assert.equal(isModelUnavailable({ status: 429, message: 'quota' }), false);
});

test('parseVariations: JSON, or one per line', () => {
  assert.deepEqual(parseVariations('["Old brick walled garden in June.", "Beech hedge garden in August."]', 5),
    ['Old brick walled garden in June.', 'Beech hedge garden in August.']);
  assert.deepEqual(parseVariations('1. Old brick walled garden in June.\n2. Beech hedge garden in August.\n', 1),
    ['Old brick walled garden in June.']);
  assert.throws(() => parseVariations('[]', 2), /No variations/);
});

test('readGeminiAnswer: Google\'s answer as streamed through the plugin', async () => {
  const { readGeminiAnswer } = await import('../services/wordpress.ts');
  const answer = '          ' + JSON.stringify({ candidates: [{ content: { parts: [
    { inlineData: { mimeType: 'image/png', data: 'THOUGHT' }, thought: true },
    { text: 'Here it is.' },
    { inlineData: { mimeType: 'image/jpeg', data: 'FINAL' } },
  ] }, finishReason: 'STOP' }] });
  const reply = readGeminiAnswer(answer);
  assert.deepEqual(reply.image, { data: 'FINAL', mimeType: 'image/jpeg' });
  assert.equal(reply.text, 'Here it is.');
  assert.throws(() => readGeminiAnswer('  {"error":{"code":429,"message":"Your prepayment credits are depleted."}}'),
    err => err.status === 429 && /credits/.test(err.message));
  assert.throws(() => readGeminiAnswer('  {"error":{"code":404,"message":"models/x is not found"}}'), err => err.status === 404);
  assert.throws(() => readGeminiAnswer('  {"candidates":[{"content":{"parts":[{"inlineData":{"data":"AAA'), /cut off/);
});
