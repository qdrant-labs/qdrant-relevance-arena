/*
 * SPDX-License-Identifier: Apache-2.0
 *
 * Bundles the upstream UI into dist/, applying ui/changes.mjs on the way.
 */
import { copyFileSync, cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';
import sass from 'sass';
import { changes, overrides } from './changes.mjs';

const ui = dirname(fileURLToPath(import.meta.url));
const root = dirname(ui);
const upstream = join(ui, 'upstream');
const platform = join(ui, 'platform');
const dist = join(root, 'dist');
const oui = join(root, 'node_modules/@opensearch-project/oui');

const applied = new Set();

function readUpstream(file) {
  const name = relative(upstream, file).split(sep).join('/');
  if (overrides[name]) {
    applied.add(name);
    return readFileSync(join(ui, 'overrides', overrides[name]), 'utf8');
  }
  let source = readFileSync(file, 'utf8');
  for (const [from, to] of changes[name] ?? []) {
    const parts = source.split(from);
    if (parts.length !== 2) {
      throw new Error(`${name}: expected this text once, found it ${parts.length - 1} times:\n${from}`);
    }
    source = parts.join(to);
  }
  if (changes[name]) applied.add(name);
  return source;
}

const plugin = {
  name: 'upstream-ui',
  setup(build) {
    const to = (filter, path) => build.onResolve({ filter }, () => ({ path }));
    to(/\/src\/plugins\/opensearch_dashboards_react\/public$/, join(platform, 'dashboards_react.tsx'));
    to(/^(\.\.\/)+(src\/)?core\/public$|\/src\/(core|plugins)\//, join(platform, 'core.ts'));
    to(/^@osd\/i18n/, join(platform, 'i18n.tsx'));
    // OUI is OpenSearch's Apache-licensed fork of Elastic UI, with the same component names.
    to(/^@elastic\/eui$/, join(oui, 'es/index.js'));
    to(/^@opensearch\/datemath$/, join(root, 'node_modules/@elastic/datemath/target/index.js'));
    build.onResolve({ filter: /^upstream\// }, ({ path }) =>
      build.resolve(`./${path.slice('upstream/'.length)}`, { resolveDir: upstream, kind: 'import-statement' })
    );

    build.onLoad({ filter: /\.tsx?$/ }, ({ path }) => {
      if (!path.startsWith(upstream + sep)) return undefined;
      return {
        contents: readUpstream(path),
        loader: path.endsWith('x') ? 'tsx' : 'ts',
        resolveDir: dirname(path),
      };
    });

    build.onLoad({ filter: /\.scss$/ }, ({ path }) => {
      // Dashboards puts these variables and mixins in scope for every stylesheet.
      const source = `@import '@elastic/eui/src/themes/oui/oui_globals';\n${readFileSync(path, 'utf8')}`;
      const { css } = sass.compileString(source, {
        url: pathToFileURL(path),
        quietDeps: true,
        importers: [
          {
            findFileUrl: (name) =>
              name.startsWith('@elastic/eui/')
                ? pathToFileURL(join(oui, name.slice('@elastic/eui/'.length)))
                : null,
          },
        ],
      });
      return { contents: css, loader: 'css', resolveDir: dirname(path) };
    });
  },
};

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });

const result = await esbuild.build({
  entryPoints: { app: join(platform, 'main.tsx') },
  outdir: dist,
  bundle: true,
  minify: true,
  format: 'esm',
  splitting: true,
  chunkNames: 'chunks/[name]-[hash]',
  assetNames: 'chunks/[name]-[hash]',
  target: 'es2022',
  jsx: 'transform',
  loader: { '.svg': 'dataurl', '.png': 'dataurl', '.ttf': 'file', '.js': 'jsx' },
  define: { 'process.env.NODE_ENV': '"production"', global: 'window' },
  // Licenses of the bundled packages.
  legalComments: 'linked',
  metafile: true,
  plugins: [plugin],
  logLevel: 'warning',
});

const missed = [...Object.keys(changes), ...Object.keys(overrides)].filter((name) => !applied.has(name));
if (missed.length) throw new Error(`These changed files are no longer part of the UI: ${missed.join(', ')}`);

// Centers the logo's symbol, which is 70 by 80, on a square: browsers may stretch other shapes.
const symbol = readFileSync(join(platform, 'logo/qdrant-brandmark-primary.svg'), 'utf8');
const favicon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 80">${symbol.replace('<svg ', '<svg x="5" ')}</svg>`;

writeFileSync(
  join(dist, 'index.html'),
  `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Relevance Arena</title>
    <link rel="icon" type="image/svg+xml" href="data:image/svg+xml,${encodeURIComponent(favicon)}">
    <link rel="stylesheet" href="/app.css">
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/app.js"></script>
  </body>
</html>
`
);
copyFileSync(join(root, 'LICENSE'), join(dist, 'LICENSE.txt'));
copyFileSync(join(root, 'NOTICE'), join(dist, 'NOTICE.txt'));
copyFileSync(join(platform, 'fonts/OFL-MonaSans.txt'), join(dist, 'OFL-MonaSans.txt'));

// The lab, at /lab/. It refers to the font and logo by the path they have in the project,
// so that it also works when opened from disk.
cpSync(join(root, 'lab'), join(dist, 'lab'), { recursive: true });
for (const name of ['fonts', 'logo']) cpSync(join(platform, name), join(dist, 'ui/platform', name), { recursive: true });

const entry = Object.entries(result.metafile.outputs).find(([name]) => name.endsWith('dist/app.js'))[1];
const initial = [entry, ...entry.imports.filter((i) => i.kind === 'import-statement').map((i) => result.metafile.outputs[i.path])];
const megabytes = (bytes) => `${(bytes / 1e6).toFixed(1)} MB`;
console.log(`Built the UI: ${megabytes(initial.reduce((sum, o) => sum + o.bytes, 0))} of JavaScript to start`);
