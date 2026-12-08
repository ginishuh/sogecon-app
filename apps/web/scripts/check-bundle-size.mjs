#!/usr/bin/env node
import { existsSync, statSync, readdirSync, readFileSync } from 'node:fs';
import { join, dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

function getArg(name, fallback) {
  const idx = process.argv.indexOf(name);
  if (idx !== -1 && process.argv[idx + 1]) return process.argv[idx + 1];
  return fallback;
}

function getArgs(name) {
  const args = [];
  for (let i = 0; i < process.argv.length; i += 1) {
    if (process.argv[i] !== name) continue;
    const value = process.argv[i + 1];
    if (value) args.push(value);
  }
  return args;
}

const maxKb = Number(getArg('--max-kb', '1000'));
// Resolve project root relative to this script (apps/web)
const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const projectDir = resolve(getArg('--project-dir', join(__dirname, '..')));
const chunksDir = join(projectDir, '.next', 'static', 'chunks');
const rawExcludePrefixes = getArgs('--exclude-prefix');

function normalizeRelPath(value) {
  return value.replaceAll('\\', '/').replace(/^\.\//, '');
}

function normalizePrefix(prefix) {
  let out = normalizeRelPath(prefix).replace(/^\//, '');
  if (out && !out.endsWith('/')) out = `${out}/`;
  return out;
}

const excludePrefixes = rawExcludePrefixes.map(normalizePrefix).filter(Boolean);

function shouldExclude(relPath) {
  if (excludePrefixes.length === 0) return false;
  const rel = normalizeRelPath(relPath);
  return excludePrefixes.some((prefix) => rel.startsWith(prefix));
}

function routeStartsWithPrefix(route, routePrefix) {
  const prefix = routePrefix.endsWith('/') ? routePrefix.slice(0, -1) : routePrefix;
  return route === prefix || route.startsWith(routePrefix);
}

function toRoutePrefix(prefix) {
  if (!prefix.startsWith('app/')) return null;
  const pathPart = prefix.slice('app/'.length).replace(/\/$/, '');
  if (!pathPart) return '/';
  return `/${pathPart}/`;
}

function getExcludedSharedChunks() {
  if (excludePrefixes.length === 0) return new Set();
  const routePrefixes = excludePrefixes
    .map(toRoutePrefix)
    .filter((value) => typeof value === 'string');
  if (routePrefixes.length === 0) return new Set();

  const appManifestPath = join(projectDir, '.next', 'app-build-manifest.json');
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(appManifestPath, 'utf8'));
  } catch {
    return new Set();
  }

  const pages = (parsed && typeof parsed === 'object' && 'pages' in parsed)
    ? parsed.pages
    : parsed;

  if (!pages || typeof pages !== 'object') return new Set();

  const chunkConsumers = new Map();
  for (const [route, assets] of Object.entries(pages)) {
    if (typeof route !== 'string' || !Array.isArray(assets)) continue;
    for (const asset of assets) {
      if (typeof asset !== 'string') continue;
      if (!asset.startsWith('static/chunks/') || !asset.endsWith('.js')) continue;
      const relFile = normalizeRelPath(asset.slice('static/chunks/'.length));
      const consumers = chunkConsumers.get(relFile);
      if (consumers) consumers.add(route);
      else chunkConsumers.set(relFile, new Set([route]));
    }
  }

  const excludedShared = new Set();
  for (const [relFile, consumers] of chunkConsumers.entries()) {
    if (consumers.size === 0) continue;
    const excludedOnly = Array.from(consumers).every((route) =>
      routePrefixes.some((routePrefix) => routeStartsWithPrefix(route, routePrefix))
    );
    if (excludedOnly) excludedShared.add(relFile);
  }
  return excludedShared;
}

function listClientReferenceManifests(dir) {
  const manifests = [];
  const stack = [dir];
  while (stack.length) {
    const current = stack.pop();
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) stack.push(path);
      else if (entry.name.endsWith('_client-reference-manifest.js')) {
        manifests.push(path);
      }
    }
  }
  return manifests;
}

function routeFromClientManifest(manifestPath, appServerDir) {
  const rel = normalizeRelPath(relative(appServerDir, manifestPath));
  const withoutSuffix = rel
    .replace(/(^|\/)page_client-reference-manifest\.js$/, '')
    .replace(/(^|\/)route_client-reference-manifest\.js$/, '');
  return withoutSuffix ? `/${withoutSuffix}` : '/';
}

function parseClientReferenceManifest(manifestPath) {
  const source = readFileSync(manifestPath, 'utf8');
  if (!source.includes('__RSC_MANIFEST')) {
    throw new Error(`Next 16 client manifest 형식을 해석할 수 없습니다: ${manifestPath}`);
  }

  const sandbox = { __RSC_MANIFEST: Object.create(null) };
  try {
    runInNewContext(source, sandbox, { filename: manifestPath, timeout: 1000 });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Next 16 client manifest 형식을 해석할 수 없습니다: ${manifestPath} (${detail})`);
  }

  const rscManifest = sandbox.__RSC_MANIFEST;
  if (!rscManifest || typeof rscManifest !== 'object') {
    throw new Error(`Next 16 client manifest 형식을 해석할 수 없습니다: ${manifestPath}`);
  }
  const entries = Object.values(rscManifest);
  if (entries.length !== 1) {
    throw new Error(`Next 16 client manifest 형식을 해석할 수 없습니다: ${manifestPath}`);
  }
  return entries[0];
}

function readClientChunks(manifestPath) {
  const parsed = parseClientReferenceManifest(manifestPath);
  if (!parsed || typeof parsed !== 'object' || !parsed.clientModules || typeof parsed.clientModules !== 'object') {
    throw new Error(`Next 16 clientModules가 없습니다: ${manifestPath}`);
  }
  return Object.values(parsed.clientModules).flatMap((clientModule) => {
    if (!clientModule || typeof clientModule !== 'object') return [];
    return Array.isArray(clientModule.chunks) ? clientModule.chunks : [];
  });
}

function addStaticChunks(target, assets) {
  for (const asset of assets) {
    if (typeof asset !== 'string') continue;
    const chunkMarker = 'static/chunks/';
    const markerIndex = asset.indexOf(chunkMarker);
    if (markerIndex === -1 || !asset.endsWith('.js')) continue;
    const chunkPath = decodeURIComponent(asset.slice(markerIndex + chunkMarker.length));
    target.add(normalizeRelPath(chunkPath));
  }
}

function getNext16IncludedChunks() {
  const appServerDir = join(projectDir, '.next', 'server', 'app');
  if (!existsSync(appServerDir)) return null;
  const manifests = listClientReferenceManifests(appServerDir);
  if (manifests.length === 0) return null;

  const included = new Set();
  const rootManifest = JSON.parse(
    readFileSync(join(projectDir, '.next', 'build-manifest.json'), 'utf8')
  );
  addStaticChunks(included, rootManifest.polyfillFiles ?? []);
  addStaticChunks(included, rootManifest.rootMainFiles ?? []);
  const rootChunkCount = included.size;

  const excludedRoutes = excludePrefixes
    .map(toRoutePrefix)
    .filter((value) => typeof value === 'string');
  let includedManifestCount = 0;
  for (const manifest of manifests) {
    const route = routeFromClientManifest(manifest, appServerDir);
    if (excludedRoutes.some((prefix) => routeStartsWithPrefix(route, prefix))) {
      continue;
    }
    includedManifestCount += 1;
    addStaticChunks(included, readClientChunks(manifest));
  }
  if (includedManifestCount === 0) {
    throw new Error('Next 16 공개 라우트 매니페스트가 0건입니다. 제외 조건을 확인하세요.');
  }
  if (included.size <= rootChunkCount) {
    throw new Error('Next 16 라우트 청크가 계측되지 않았습니다. 매니페스트 형식을 확인하세요.');
  }
  return {
    chunks: included,
    includedManifestCount,
    manifestCount: manifests.length,
  };
}

function listJsSizes(dir) {
  let total = 0;
  let chunkCount = 0;
  const next16Measurement = getNext16IncludedChunks();
  if (next16Measurement) {
    for (const relFile of next16Measurement.chunks) {
      total += statSync(join(dir, relFile)).size;
    }
    return {
      total,
      chunkCount: next16Measurement.chunks.size,
      mode: 'next16-client-reference-manifest',
      manifestSummary: `${next16Measurement.includedManifestCount}/${next16Measurement.manifestCount}`,
    };
  }

  const excludedSharedChunks = getExcludedSharedChunks();
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop();
    const relDir = normalizeRelPath(relative(chunksDir, d));
    if (relDir && shouldExclude(`${relDir}/`)) continue;
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      const st = statSync(p);
      if (st.isDirectory()) stack.push(p);
      else if (name.endsWith('.js')) {
        const relFile = normalizeRelPath(relative(chunksDir, p));
        if (shouldExclude(relFile)) continue;
        if (excludedSharedChunks.has(relFile)) continue;
        total += st.size;
        chunkCount += 1;
      }
    }
  }
  return { total, chunkCount, mode: 'legacy-directory-walk', manifestSummary: null };
}

try {
  const measurement = listJsSizes(chunksDir);
  const totalKb = Math.round(measurement.total / 1024);
  console.log(`Measurement mode: ${measurement.mode}`);
  if (measurement.manifestSummary) {
    console.log(`Included route manifests: ${measurement.manifestSummary}`);
  }
  console.log(`Measured JS chunks: ${measurement.chunkCount}`);
  console.log(`Total JS in .next/static/chunks: ${totalKb} KB (limit ${maxKb} KB)`);
  if (excludePrefixes.length > 0) {
    console.log(`Excluded prefixes: ${excludePrefixes.join(', ')}`);
  }
  if (totalKb > maxKb) {
    console.error(`Bundle size exceeds limit by ${totalKb - maxKb} KB`);
    process.exit(1);
  }
} catch (e) {
  console.error('Bundle size check failed:', e.message);
  process.exit(1);
}
