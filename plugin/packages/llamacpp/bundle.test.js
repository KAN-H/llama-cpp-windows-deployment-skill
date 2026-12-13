import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const read = (rel) => fs.readFileSync(path.join(HERE, rel), 'utf8');
const pkg = JSON.parse(read('package.json'));

test('manifest wires the bundle patch and the web client', () => {
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml');
  assert.equal(pkg.dsh.client.platform, 'web');
  assert.equal(pkg.exports['./client'], './client.js');
  assert.equal(pkg.exports['.'], './index.js');
});

test('every runtime file the manifest promises is present', () => {
  for (const entry of ['index.js', 'client.js', 'cordis.patch.yml', 'lib', 'core', 'clients', 'README.md', 'PRIVACY.md']) {
    assert.ok(pkg.files.includes(entry), `files[] is missing ${entry}`);
    assert.ok(fs.existsSync(path.join(HERE, entry)), `files[] promises ${entry} but it does not exist`);
  }
});

test('the client bundle id matches the package name character for character', () => {
  const source = read('client.js');
  const match = source.match(/__ModuleLoader__\.load\(\{\s*id:\s*'([^']+)'/);
  assert.ok(match, 'client.js does not call __ModuleLoader__.load with a literal id');
  assert.equal(match[1], pkg.name);
});

test('the bundle requires only react and returns a plugin object', () => {
  const source = read('client.js');
  const requires = [...source.matchAll(/require\(\s*'([^']+)'\s*\)/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(requires)], ['react']);
  assert.equal(/\bimport\s+[\w{*]/.test(source), false, 'no ESM import inside a bundle');
  assert.match(source, /exports\.inject\s*=\s*\[[^\]]*'slots'/);
  assert.match(source, /exports\.apply\s*=\s*\w+/);
  assert.match(source, /return module\.exports/);
});

test('the patch inserts a row and keeps the switches off by default', () => {
  const patch = read('cordis.patch.yml');
  assert.match(patch, /^- insert:/m, 'a bare "- id:" row would be silently skipped');
  assert.match(patch, new RegExp(`name: '${pkg.name.replace(/[/]/g, '\\/')}'`));
  assert.match(patch, /launcherRoot: ''/, 'no machine-specific default');
  assert.equal(/allowLaunch: true/.test(patch), false);
  assert.equal(/allowLauncherWrites: true/.test(patch), false);
  assert.equal(/[A-Za-z]:\\\\/.test(patch), false, 'no drive-letter paths in the patch');
});

test('the bundle evaluates in a bare context and exports a usable plugin', async () => {
  const vm = await import('node:vm');

  // Generous React stub: any hook is a no-op, createElement renders nothing,
  // and Component is a real constructor so `extends` works.
  const React = new Proxy(function Component() {}, {
    get(_target, prop) {
      if (prop === 'createElement') return () => null;
      if (prop === 'Component') return function Component() {};
      if (prop === 'Fragment') return 'Fragment';
      return () => null;
    },
  });

  const loaded = [];
  const noop = () => {};
  const sandbox = {
    console: { warn: noop, error: noop, log: noop },
    setTimeout: noop,
    clearTimeout: noop,
    setInterval: () => 0,
    clearInterval: noop,
    fetch: async () => { throw new Error('no network in this test'); },
    document: {
      createElement: () => ({ style: {}, setAttribute: noop, appendChild: noop }),
      head: { appendChild: noop },
      addEventListener: noop,
      removeEventListener: noop,
      body: { appendChild: noop },
    },
    navigator: { language: 'en' },
    window: {
      __ModuleLoader__: {
        load(spec) {
          loaded.push({ id: spec.id, exports: spec.factory((name) => {
            if (name === 'react') return React;
            throw new Error(`unexpected require(${name})`);
          }) });
        },
      },
      addEventListener: noop,
      removeEventListener: noop,
      location: { search: '', pathname: '/' },
      sessionStorage: { getItem: () => null, setItem: noop },
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(read('client.js'), sandbox, { filename: 'client.js' });

  assert.equal(loaded.length, 1, 'the bundle must register exactly once');
  assert.equal(loaded[0].id, pkg.name);
  assert.equal(typeof loaded[0].exports.apply, 'function', 'no apply = "invalid plugin" on boot');
  assert.ok(Array.isArray(loaded[0].exports.inject), 'inject must be an array');
  assert.ok(loaded[0].exports.inject.includes('slots'));
});
