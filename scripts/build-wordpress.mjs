// Builds the WordPress plugin: the app bundled into wordpress/ottena-scene-studio/app, then a zip to install
// from Plugins, Add New, Upload Plugin.
//
//   npm install && node scripts/build-wordpress.mjs
//
// The background-removal library is not bundled: in WordPress it loads from its CDN (jsDelivr), with its
// runtime files from the same place, which is how the library is designed to be used without a bundler.
// Environment: ESBUILD_PATH and NODE_PATHS (colon-separated) for machines without this repo's node_modules.
import { readFileSync, writeFileSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { execSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pluginDir = path.join(root, 'wordpress', 'ottena-scene-studio');
const appDir = path.join(pluginDir, 'app');
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const transformersVersion = pkg.dependencies['@huggingface/transformers'].replace(/^[^\d]*/, '');

const { build } = await import(process.env.ESBUILD_PATH || 'esbuild');

let commit = 'local';
try {
  commit = execSync('git rev-parse --short HEAD', { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
} catch {
  // Not a git checkout.
}

// The plugin's version follows the app's.
for (const [file, pattern, replacement] of [
  ['ottena-scene-studio.php', /^( \* Version:\s+).*$/m, `$1${pkg.version}`],
  ['ottena-scene-studio.php', /define\('OSS_VERSION', '[^']*'\);/, `define('OSS_VERSION', '${pkg.version}');`],
]) {
  const target = path.join(pluginDir, file);
  writeFileSync(target, readFileSync(target, 'utf8').replace(pattern, replacement));
}

rmSync(appDir, { recursive: true, force: true });
mkdirSync(appDir, { recursive: true });

const plugin = {
  name: 'wordpress',
  setup(b) {
    // Bundled runtime file URLs are only used outside WordPress (configureRuntime skips them when empty).
    b.onResolve({ filter: /\?url$/ }, args => ({ path: args.path, namespace: 'empty-url' }));
    b.onLoad({ filter: /.*/, namespace: 'empty-url' }, () => ({ contents: 'export default ""', loader: 'js' }));
    b.onResolve({ filter: /^@huggingface\/transformers$/ }, () => ({
      path: `https://cdn.jsdelivr.net/npm/@huggingface/transformers@${transformersVersion}`, external: true,
    }));
  },
};

await build({
  entryPoints: [path.join(root, 'index.tsx')],
  bundle: true,
  format: 'esm',
  splitting: false,
  outfile: path.join(appDir, 'scene-studio.js'),
  jsx: 'automatic',
  minify: true,
  sourcemap: false,
  target: ['es2022'],
  legalComments: 'none',
  plugins: [plugin],
  nodePaths: (process.env.NODE_PATHS || '').split(':').filter(Boolean),
  logLevel: 'warning',
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __APP_COMMIT__: JSON.stringify(commit),
    __APP_BUILT__: JSON.stringify(new Date().toISOString()),
    'process.env.NODE_ENV': '"production"',
  },
});

// The page's <head> (fonts, Tailwind and its theme, base styles), from the app's own index.html.
const html = readFileSync(path.join(root, 'index.html'), 'utf8');
const head = html.slice(html.indexOf('<head>') + 6, html.indexOf('</head>'))
  .replace(/\s*<meta charset[^>]*>/i, '')
  .replace(/\s*<meta name="viewport"[^>]*>/i, '')
  .replace(/\s*<title>[^<]*<\/title>/i, '');
writeFileSync(path.join(appDir, 'head.html'), head.trim() + '\n');
writeFileSync(path.join(appDir, 'index.php'), '<?php\n// Silence is golden.\n');

const distDir = path.join(root, 'dist-wordpress');
mkdirSync(distDir, { recursive: true });
const zip = path.join(distDir, `ottena-scene-studio-${pkg.version}.zip`);
if (existsSync(zip)) rmSync(zip);
execSync(`zip -qr ${JSON.stringify(zip)} ottena-scene-studio -x '*.DS_Store'`, { cwd: path.join(root, 'wordpress') });
console.log(`Built ${path.relative(root, zip)}`);
