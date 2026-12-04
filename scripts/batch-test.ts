/*
 * Run the Original engine on a folder of product photos, exactly as the app does, and save the results.
 *
 *   npx tsx scripts/batch-test.ts --photos ./test-photos --scene "A walled English cottage garden in June"
 *
 * Options: --engine original|hybrid (default original)  --size 1K|2K|4K (default 2K)
 *          --fixed (every photo shows the approved view instead of letting its angle show more of the garden)
 *          --out ./test-output (default)   --concurrency 3 (default)
 *          --scene-photo <file name> (the photo to build the scene from; choose your widest shot)
 * Reads GEMINI_API_KEY from the environment or from .env / .env.local in the project folder.
 * The scene photo (default: first alphabetically) becomes the shared scene, like "Create scene from selected photo".
 */
import { readFileSync, readdirSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { GoogleGenAI } from '@google/genai';
import { generateOriginal } from '../services/originalGenerate.ts';
import { getClosestAspectRatio } from '../services/geminiService.ts';

const args = process.argv.slice(2);
const opt = (name: string, fallback = '') => {
  const i = args.indexOf('--' + name);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : fallback;
};
const photosDir = opt('photos');
const scene = opt('scene');
const engine = opt('engine', 'original') === 'hybrid' ? 'hybrid' : 'original';
const imageSize = opt('size', '2K');
const outDir = opt('out', 'test-output');
const concurrency = Math.max(1, Number(opt('concurrency', '3')) || 3);
const vary = !args.includes('--fixed');
if (!photosDir || !scene) {
  console.error('Usage: npx tsx scripts/batch-test.ts --photos <folder> --scene "<description>"');
  process.exit(1);
}

for (const file of ['.env.local', '.env']) {
  if (!existsSync(file)) continue;
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*"?([^"\n]*)"?\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
}
if (!process.env.GEMINI_API_KEY) {
  console.error('GEMINI_API_KEY is not set.');
  process.exit(1);
}

// Width and height from the file header, so no image library is needed.
function dimensions(buf: Buffer): { width: number; height: number } {
  if (buf.readUInt32BE(0) === 0x89504e47) return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  if (buf.toString('ascii', 0, 4) === 'RIFF') {
    const kind = buf.toString('ascii', 12, 16);
    if (kind === 'VP8X') return { width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3) };
    if (kind === 'VP8L') {
      const b = buf.readUInt32LE(21);
      return { width: 1 + (b & 0x3fff), height: 1 + ((b >> 14) & 0x3fff) };
    }
    return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
  }
  let i = 2;
  while (i < buf.length) {
    const marker = buf[i + 1];
    const len = buf.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
    }
    i += 2 + len;
  }
  throw new Error('Unreadable image');
}

const mimeOf = (f: string) => /\.png$/i.test(f) ? 'image/png' : /\.webp$/i.test(f) ? 'image/webp' : 'image/jpeg';
const photos = readdirSync(photosDir).filter(f => /\.(jpe?g|png|webp)$/i.test(f)).sort();
if (!photos.length) {
  console.error('No photos in ' + photosDir);
  process.exit(1);
}
mkdirSync(outDir, { recursive: true });
const client = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

const load = (file: string) => {
  const buf = readFileSync(path.join(photosDir, file));
  const { width, height } = dimensions(buf);
  return { source: `data:${mimeOf(file)};base64,${buf.toString('base64')}`, aspectRatio: getClosestAspectRatio(width, height) };
};
const save = (name: string, image: { data?: string; mimeType?: string }) => {
  const ext = image.mimeType === 'image/png' ? 'png' : image.mimeType === 'image/webp' ? 'webp' : 'jpg';
  const file = path.join(outDir, `${name}.${ext}`);
  writeFileSync(file, Buffer.from(image.data!, 'base64'));
  return file;
};

const report: { photo: string; seconds: number; model?: string; file?: string; error?: string }[] = [];
const startAll = Date.now();

// 1. The shared scene: the first photo with its background replaced.
const scenePhoto = opt('scene-photo');
if (scenePhoto && !photos.includes(scenePhoto)) throw new Error(scenePhoto + ' is not in ' + photosDir);
const first = scenePhoto || photos[0];
const rest = photos.filter(p => p !== first);
let t = Date.now();
const firstPhoto = load(first);
const master = await generateOriginal(client, { engine, description: scene, imageSize, aspectRatio: firstPhoto.aspectRatio, furniture: firstPhoto });
if (!master.image?.data) throw new Error('No image returned for the scene photo.');
const masterUrl = `data:${master.image.mimeType || 'image/png'};base64,${master.image.data}`;
// The shared location is the first photo with its furniture cleared, so nothing can be copied from it.
t = Date.now();
const cleared = await generateOriginal(client, { engine, description: scene, imageSize, aspectRatio: firstPhoto.aspectRatio,
  reference: { source: masterUrl, viewpoint: '', clear: true } });
if (!cleared.image?.data) throw new Error('No image returned for the empty scene.');
const sceneUrl = `data:${cleared.image.mimeType || 'image/png'};base64,${cleared.image.data}`;
save('00-scene-empty', cleared.image);
console.log(`empty  scene  ${((Date.now() - t) / 1000).toFixed(1)}s`);
report.push({ photo: first, seconds: (Date.now() - t) / 1000, model: master.model, file: save('00-scene-' + path.parse(first).name, master.image) });
console.log(`scene  ${first}  ${report[0].seconds.toFixed(1)}s  ${master.model}`);

// 2. Every other photo matched to that scene, a few at a time.
const queue = rest.entries();
await Promise.all(Array.from({ length: Math.min(concurrency, rest.length) }, async () => {
  for (const [i, photo] of queue) {
    const started = Date.now();
    try {
      const p = load(photo);
      const { model, image } = await generateOriginal(client, {
        engine, description: scene, imageSize, aspectRatio: p.aspectRatio, furniture: p,
        reference: { source: sceneUrl, viewpoint: vary ? 'neighbouring' : '', instructions: scene },
      });
      if (!image?.data) throw new Error('No image returned');
      const file = save(String(i + 1).padStart(2, '0') + '-' + path.parse(photo).name, image);
      report.push({ photo, seconds: (Date.now() - started) / 1000, model, file });
      console.log(`photo  ${photo}  ${((Date.now() - started) / 1000).toFixed(1)}s  ${model}`);
    } catch (error) {
      report.push({ photo, seconds: (Date.now() - started) / 1000, error: String((error as Error).message || error) });
      console.log(`FAILED ${photo}: ${(error as Error).message}`);
    }
  }
}));

writeFileSync(path.join(outDir, 'report.json'), JSON.stringify({
  scene, engine, imageSize, vary, totalSeconds: (Date.now() - startAll) / 1000, results: report,
}, null, 2));
console.log(`Done in ${((Date.now() - startAll) / 1000).toFixed(1)}s. Results in ${outDir}/`);
