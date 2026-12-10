import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openAiSize, openAiBody, generateOpenAI, OPENAI_IMAGE_MODEL } from '../services/openaiGenerate.ts';

const photo = 'data:image/jpeg;base64,AA==';
const scene = 'data:image/jpeg;base64,U0NFTkU=';

test('openAiSize: sides divisible by 16, near the aspect ratio, within the budget', () => {
  for (const [ratio, size] of [['3:2', '2K'], ['4:5', '2K'], ['16:9', '4K'], ['1:1', '1K'], ['2:3', '4K']]) {
    const [w, h] = openAiSize(ratio, size).split('x').map(Number);
    const [a, b] = ratio.split(':').map(Number);
    assert.equal(w % 16, 0); assert.equal(h % 16, 0);
    assert.ok(Math.abs(w / h - a / b) < 0.03, `${ratio} -> ${w}x${h}`);
    assert.ok(w <= 3840 && h <= 3840);
    assert.ok(Math.max(w, h) <= (size === '1K' ? 1536 : 2560) && Math.min(w, h) <= (size === '1K' ? 1024 : 1440), `${w}x${h}`);
  }
  assert.equal(openAiSize('3:2', '2K'), '2160x1440');
  assert.equal(openAiSize('3:2', '4K'), '2160x1440');
  assert.equal(openAiSize('4:5', '2K'), '1440x1792');
});

test('openAiBody: Sunburst, the whole-photo brief, photo then scene photo, JPEG out', () => {
  const body = openAiBody({ description: 'walled garden', imageSize: '2K', aspectRatio: '3:2',
    furniture: { source: photo, aspectRatio: '3:2', refreshGround: true, padded: true, sceneImage: scene } });
  assert.equal(body.model, OPENAI_IMAGE_MODEL);
  assert.equal(body.model, 'gpt-image-2.5-sunburst');
  assert.deepEqual(body.images, [{ image_url: photo }, { image_url: scene }]);
  assert.match(body.prompt, /^You are a high-precision photographic compositor/);
  assert.match(body.prompt, /Edit this real photograph\./);
  assert.match(body.prompt, /soft, blurred stretch of its edges/);
  assert.match(body.prompt, /Image 2 is a strip of the same garden, cut from above the furniture/);
  assert.equal(body.quality, 'high');
  assert.equal(body.output_format, 'jpeg');
  assert.match(body.prompt, /unretouched photograph from a real camera/);
  assert.throws(() => openAiBody({ description: 'g', imageSize: '2K', aspectRatio: '3:2',
    furniture: { source: photo, aspectRatio: '3:2', mask: 'data:image/png;base64,AA==' } }), /whole photo/);
});

test('generateOpenAI: posts JSON with the key and returns a JPEG data URL; passes errors on', async () => {
  const calls = [];
  const ok = async (url, init) => {
    calls.push({ url, init });
    return new Response(JSON.stringify({ model: 'gpt-image-2.5-sunburst-2026-09-08', data: [{ b64_json: 'QUJD' }], usage: { total_tokens: 9 } }), { status: 200 });
  };
  const out = await generateOpenAI('sk-test', { description: 'g', imageSize: '2K', aspectRatio: '3:2',
    furniture: { source: photo, aspectRatio: '3:2', refreshGround: true } }, ok);
  assert.equal(calls[0].url, 'https://api.openai.com/v1/images/edits');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer sk-test');
  assert.equal(JSON.parse(calls[0].init.body).size, '2160x1440');
  assert.equal(out.dataUrl, 'data:image/jpeg;base64,QUJD');
  assert.equal(out.model, 'gpt-image-2.5-sunburst-2026-09-08');
  const refused = async () => new Response(JSON.stringify({ error: { message: 'Your organization must be verified to use this model.' } }), { status: 403 });
  await assert.rejects(generateOpenAI('sk-test', { description: 'g', imageSize: '2K', aspectRatio: '3:2',
    furniture: { source: photo, aspectRatio: '3:2', refreshGround: true } }, refused),
    err => err.status === 403 && /GPT Image: Your organization must be verified/.test(err.message));
});

test('openAiBody: model and detail from the app settings, anything else ignored', () => {
  const base = { description: 'g', imageSize: '2K', aspectRatio: '3:2', furniture: { source: photo, aspectRatio: '3:2', refreshGround: true } };
  const chosen = openAiBody({ ...base, options: { model: 'gpt-image-2.6-sunburst', quality: 'max' } });
  assert.equal(chosen.model, 'gpt-image-2.6-sunburst');
  assert.equal(chosen.quality, 'max');
  const junk = openAiBody({ ...base, options: { model: 'dall-e-2', quality: 'ultra' } });
  assert.equal(junk.model, 'gpt-image-2.5-sunburst');
  assert.equal(junk.quality, 'high');
});
