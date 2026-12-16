import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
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
  for (const entry of ['index.js', 'client.js', 'cordis.patch.yml', 'lib', 'core', 'clients', 'skill', 'README.md', 'PRIVACY.md']) {
    assert.ok(pkg.files.includes(entry), `files[] is missing ${entry}`);
    assert.ok(fs.existsSync(path.join(HERE, entry)), `files[] promises ${entry} but it does not exist`);
  }
});

test('workspace check detects skill payload drift, missing files and extra files', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'llamacpp-payload-test-'));
  const root = path.join(temp, 'repo');
  const workspace = path.join(root, 'plugin');
  const sourceWorkspace = path.resolve(HERE, '..', '..');
  const template = path.join(temp, 'git-template');
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(temp, 'no-gitconfig') };
  try {
    fs.mkdirSync(root);
    fs.mkdirSync(template);
    execFileSync('git', ['init', '-q', '--template', template, root], { env });
    const sourceFiles = {
      'SKILL.md': 'fixture skill\n',
      'README.md': 'fixture readme\n',
      'CHANGELOG.md': 'fixture changes\n',
      LICENSE: 'fixture license\n',
      'references/example.md': 'fixture reference\n',
      'scripts/example.py': 'print("fixture")\n',
    };
    for (const [name, content] of Object.entries(sourceFiles)) {
      const source = path.join(root, ...name.split('/'));
      const target = path.join(workspace, 'packages', 'llamacpp', 'skill', ...name.split('/'));
      fs.mkdirSync(path.dirname(source), { recursive: true });
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(source, content);
      fs.writeFileSync(target, content);
    }
    execFileSync('git', ['-c', 'core.autocrlf=false', 'add', '--', ...Object.keys(sourceFiles)], { cwd: root, env });

    fs.mkdirSync(path.join(workspace, 'tools'), { recursive: true });
    fs.copyFileSync(path.join(sourceWorkspace, 'tools', 'check-workspace.mjs'), path.join(workspace, 'tools', 'check-workspace.mjs'));
    for (const name of ['package.json', 'pnpm-workspace.yaml']) {
      fs.copyFileSync(path.join(sourceWorkspace, name), path.join(workspace, name));
    }
    for (const name of ['llamacpp', 'local-llm-shim', 'suite']) {
      const dest = path.join(workspace, 'packages', name);
      fs.mkdirSync(dest, { recursive: true });
      fs.copyFileSync(path.join(sourceWorkspace, 'packages', name, 'package.json'), path.join(dest, 'package.json'));
    }

    const check = () => spawnSync(process.execPath, [path.join(workspace, 'tools', 'check-workspace.mjs')], {
      cwd: workspace, encoding: 'utf8', env,
    });
    assert.equal(check().status, 0, 'matching payload passes');
    const target = path.join(workspace, 'packages', 'llamacpp', 'skill', 'SKILL.md');
    fs.writeFileSync(target, 'changed\n');
    let result = check();
    assert.equal(result.status, 1, 'changed bytes must fail');
    assert.match(result.stderr, /W012/);
    fs.rmSync(target);
    result = check();
    assert.equal(result.status, 1, 'a missing file must fail');
    assert.match(result.stderr, /W012/);
    fs.writeFileSync(target, sourceFiles['SKILL.md']);
    fs.writeFileSync(path.join(path.dirname(target), 'unexpected.txt'), 'extra\n');
    result = check();
    assert.equal(result.status, 1, 'an unexpected file must fail');
    assert.match(result.stderr, /W012/);
    fs.rmSync(path.join(path.dirname(target), 'unexpected.txt'));
    const script = ['ROOT = "', ['D:', 'Users', 'fixture'].join(path.win32.sep), '"\n'].join('');
    fs.writeFileSync(path.join(root, 'scripts', 'example.py'), script);
    fs.writeFileSync(path.join(path.dirname(target), 'scripts', 'example.py'), script);
    result = check();
    assert.equal(result.status, 1, 'a machine-specific path in a shipped script must fail');
    assert.match(result.stderr, /W010/);
    fs.writeFileSync(path.join(root, 'scripts', 'example.py'), sourceFiles['scripts/example.py']);
    fs.writeFileSync(path.join(path.dirname(target), 'scripts', 'example.py'), sourceFiles['scripts/example.py']);
    fs.renameSync(path.join(root, 'scripts'), path.join(root, 'scripts-original'));
    fs.symlinkSync(path.join(root, 'scripts-original'), path.join(root, 'scripts'), 'junction');
    result = check();
    assert.equal(result.status, 1, 'a linked source directory must fail even when it points inside the repository');
    assert.match(result.stderr, /W012/);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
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
