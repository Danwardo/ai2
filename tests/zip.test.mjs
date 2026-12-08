// Run with: node --experimental-strip-types --test tests/zip.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createZip, crc32, dataUrlBytes } from '../services/zip.ts';

test('crc32 matches the standard check value', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
});

test('zip opens with a standard unzip tool, folders and names intact', () => {
  const enc = new TextEncoder();
  const zip = createZip([
    { name: 'pack/README.txt', data: enc.encode('hello') },
    { name: 'pack/01-chair/5-final.jpg', data: new Uint8Array([255, 216, 255, 0, 1, 2]) },
    { name: 'pack/02-bänk/manifest.json', data: enc.encode('{"a":1}') },
  ]);
  const dir = mkdtempSync(path.join(tmpdir(), 'zip-'));
  const file = path.join(dir, 'test.zip');
  writeFileSync(file, zip);
  const out = execFileSync('python3', ['-I', '-c', `
import zipfile,sys
z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None
print('|'.join(z.namelist())); print(z.read('pack/README.txt').decode())`, file]).toString();
  assert.match(out, /pack\/01-chair\/5-final\.jpg/);
  assert.match(out, /pack\/02-bänk\/manifest\.json/);
  assert.match(out, /hello/);
});

test('data URL bytes', () => {
  assert.deepEqual([...dataUrlBytes('data:image/png;base64,AAEC')], [0, 1, 2]);
});
