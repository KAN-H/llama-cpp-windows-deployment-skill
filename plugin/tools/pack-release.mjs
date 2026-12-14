#!/usr/bin/env node
/**
 * Release packaging check for the three published packages (T17).
 *
 * Packs @kan-h/dsh-llamacpp, @kan-h/dsh-local-llm-shim and
 * @kan-h/dsh-llamacpp-suite with `pnpm pack` (which rewrites `workspace:*`
 * dependency specs to real versions), verifies the packed file lists and the
 * absence of machine-local or planning material, and writes a manifest with
 * per-package versions (the three packages version independently).
 *
 * Usage: node tools/pack-release.mjs [--out <dir>]
 */
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const PACKAGES = [
  { dir: 'llamacpp', name: '@kan-h/dsh-llamacpp', expect: ['package/package.json', 'package/client.js', 'package/index.js', 'package/bin/serve.mjs', 'package/skill/SKILL.md', 'package/clients/panel/locales/en.json'] },
  { dir: 'local-llm-shim', name: '@kan-h/dsh-local-llm-shim', expect: ['package/package.json', 'package/index.js', 'package/cordis.patch.yml'] },
  { dir: 'suite', name: '@kan-h/dsh-llamacpp-suite', expect: ['package/package.json', 'package/cordis.patch.yml'] },
];

const FORBIDDEN = ['/.dev-notes/', '/node_modules/', '/local/', '/logs/', '/dist/'];

function argValue(args, flag) {
  const index = args.indexOf(flag);
  return index >= 0 && args[index + 1] ? args[index + 1] : '';
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', windowsHide: true, ...options });
  if (result.error) throw result.error;
  return result;
}

function packOne(entry, outDir) {
  const pkgDir = path.join(ROOT, 'packages', entry.dir);
  const manifest = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'));
  if (manifest.name !== entry.name) throw new Error(`${entry.dir}: expected name ${entry.name}, got ${manifest.name}`);
  const before = new Set(fs.readdirSync(outDir));
  const command = process.platform === 'win32'
    ? run('cmd.exe', ['/d', '/s', '/c', `pnpm pack --pack-destination "${outDir}"`], { cwd: pkgDir, windowsVerbatimArguments: true })
    : run('pnpm', ['pack', '--pack-destination', outDir], { cwd: pkgDir });
  if (command.status !== 0) {
    throw new Error(`${entry.name}: pnpm pack failed (${command.status})\n${command.stderr || command.stdout}`);
  }
  const added = fs.readdirSync(outDir).filter((file) => !before.has(file) && file.endsWith('.tgz'));
  if (added.length !== 1) throw new Error(`${entry.name}: expected one new tarball, got ${added.join(', ') || 'none'}`);
  const file = path.join(outDir, added[0]);
  const bytes = fs.readFileSync(file);
  const list = run('tar', ['-tzf', file]);
  if (list.status !== 0) throw new Error(`${entry.name}: tar -tzf failed: ${list.stderr}`);
  const entries = list.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  for (const bad of FORBIDDEN) {
    const hit = entries.find((name) => name.includes(bad));
    if (hit) throw new Error(`${entry.name}: forbidden entry in tarball: ${hit}`);
  }
  for (const wanted of entry.expect) {
    if (!entries.includes(wanted)) throw new Error(`${entry.name}: tarball is missing ${wanted}`);
  }
  const packedJson = run('tar', ['-xOzf', file, 'package/package.json']);
  if (packedJson.status !== 0) throw new Error(`${entry.name}: cannot read packed package.json`);
  const packed = JSON.parse(packedJson.stdout);
  if (packed.version !== manifest.version) throw new Error(`${entry.name}: packed version ${packed.version} != ${manifest.version}`);
  const dependencySpecs = { ...(packed.dependencies || {}), ...(packed.peerDependencies || {}) };
  for (const [dep, spec] of Object.entries(dependencySpecs)) {
    if (String(spec).startsWith('workspace:')) {
      throw new Error(`${entry.name}: packed dependency ${dep} still uses ${spec}; publish would fail`);
    }
  }
  if (packed.scripts && (packed.scripts.preinstall || packed.scripts.install || packed.scripts.postinstall || packed.scripts.prepare)) {
    throw new Error(`${entry.name}: packed manifest contains a lifecycle build script`);
  }
  return {
    name: packed.name,
    version: packed.version,
    file: path.basename(file),
    bytes: bytes.length,
    sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
    entries: entries.length,
    dependencies: packed.dependencies || {},
  };
}

function main() {
  const args = process.argv.slice(2);
  const outDir = path.resolve(argValue(args, '--out') || path.join(ROOT, 'dist', 'release'));
  fs.mkdirSync(outDir, { recursive: true });
  for (const file of fs.readdirSync(outDir)) {
    if (file.endsWith('.tgz') || file === 'release-manifest.json') fs.rmSync(path.join(outDir, file), { force: true });
  }
  const packages = [];
  for (const entry of PACKAGES) {
    const packed = packOne(entry, outDir);
    packages.push(packed);
    console.log(`pack ${packed.name}@${packed.version} -> ${packed.file} (${packed.bytes} bytes, ${packed.entries} entries, sha256 ${packed.sha256.slice(0, 12)}…)`);
  }
  const manifest = { generatedAt: new Date().toISOString(), packages };
  const manifestFile = path.join(outDir, 'release-manifest.json');
  fs.writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  console.log(`manifest: ${manifestFile}`);
}

main();
