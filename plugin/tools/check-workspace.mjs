#!/usr/bin/env node
/**
 * Workspace invariant checker.
 *
 * Runs in CI and locally. Exits 1 on any violation so a broken skeleton cannot
 * be published. Kept dependency-free on purpose: it runs before `pnpm install`.
 *
 * Checks only invariants agreed in the spec; it deliberately does not test
 * whether the packages load inside DSH (that is the E2E suite's job).
 */
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { join, dirname, extname, isAbsolute, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url))); // plugin/
const REPO_ROOT = dirname(ROOT);

/** Expected package directory -> package name (npm scope from spec decision 4). */
const EXPECTED = {
  llamacpp: '@kan-h/dsh-llamacpp',
  'local-llm-shim': '@kan-h/dsh-local-llm-shim',
  suite: '@kan-h/dsh-llamacpp-suite',
};

/** Install-lifecycle scripts that would force DSH users through build approval. */
const FORBIDDEN_SCRIPTS = ['preinstall', 'install', 'postinstall', 'prepare'];

/** Text files scanned for machine-specific absolute paths. */
const PATH_SCAN_EXT = new Set([
  '.bat', '.css', '.example', '.html', '.ini', '.js', '.json', '.md',
  '.mjs', '.ps1', '.py', '.sh', '.txt', '.yml', '.yaml',
]);
const HOST_PATH_PATTERNS = [
  /[A-Za-z]:\\Users\\/,
  /[A-Za-z]:\\dev\\/,
  /\/home\/[a-z]+\//,
];

const violations = [];
const fail = (code, message) => violations.push({ code, message });

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    fail('W000', `cannot read ${relative(ROOT, file)}: ${error.message}`);
    return null;
  }
}

function isDir(p) {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

// --- W001 root manifest -----------------------------------------------------
const rootPkg = readJson(join(ROOT, 'package.json'));
if (!rootPkg) {
  fail('W001', 'plugin/package.json is missing');
} else {
  if (rootPkg.private !== true) fail('W001', 'plugin/package.json must set "private": true');
  if (!rootPkg.packageManager) fail('W001', 'plugin/package.json must pin "packageManager"');
}

// --- W002 workspace globs ---------------------------------------------------
let workspaceText = '';
try {
  workspaceText = readFileSync(join(ROOT, 'pnpm-workspace.yaml'), 'utf8');
} catch {
  fail('W002', 'plugin/pnpm-workspace.yaml is missing');
}
// Match the glob entry itself, not the `packages:` key above it.
if (workspaceText && !/^\s*-\s*['"]?packages\/\*['"]?\s*$/m.test(workspaceText)) {
  fail('W002', 'pnpm-workspace.yaml must list a "packages/*" entry');
}

// --- W003..W009 per package -------------------------------------------------
for (const [dir, name] of Object.entries(EXPECTED)) {
  const pkgDir = join(ROOT, 'packages', dir);
  if (!isDir(pkgDir)) {
    fail('W003', `packages/${dir}/ is missing`);
    continue;
  }
  const pkg = readJson(join(pkgDir, 'package.json'));
  if (!pkg) continue;

  if (pkg.name !== name) fail('W004', `packages/${dir}: name must be "${name}", found "${pkg.name}"`);

  if (pkg.private === true) fail('W005', `packages/${dir}: publishable package must not be private`);

  for (const hook of FORBIDDEN_SCRIPTS) {
    if (pkg.scripts && Object.hasOwn(pkg.scripts, hook)) {
      fail('W006', `packages/${dir}: "${hook}" script forces build approval on install`);
    }
  }

  if (!Array.isArray(pkg.files) || pkg.files.length === 0) {
    fail('W007', `packages/${dir}: "files" must be a non-empty array`);
  }

  if (typeof pkg.license !== 'string' || pkg.license.trim() === '') {
    fail('W008', `packages/${dir}: "license" is required`);
  }

  if (typeof pkg.version !== 'string' || !/^\d+\.\d+\.\d+(?:-[\w.]+)?$/.test(pkg.version)) {
    fail('W009', `packages/${dir}: "version" must be semver, found "${pkg.version}"`);
  }
}

// --- W011 suite depends on the two real packages ----------------------------
const suiteDir = join(ROOT, 'packages', 'suite');
if (isDir(suiteDir)) {
  const suite = readJson(join(suiteDir, 'package.json'));
  if (suite) {
    const deps = { ...(suite.dependencies ?? {}) };
    const wanted = [EXPECTED.llamacpp, EXPECTED['local-llm-shim']];
    const found = Object.keys(deps).filter((k) => k.startsWith('@kan-h/')).sort();
    if (found.join(',') !== [...wanted].sort().join(',')) {
      fail('W011', `packages/suite: must depend on exactly ${wanted.join(' + ')}, found ${found.join(' + ') || '(none)'}`);
    }
    for (const dep of wanted) {
      if (deps[dep] !== 'workspace:*') {
        fail('W011', `packages/suite: dependency ${dep} must use "workspace:*"`);
      }
    }
  }
}

// --- W012 vendored skill matches the tracked public payload -----------------
const payloadDir = join(ROOT, 'packages', 'llamacpp', 'skill');
const payloadEntries = ['SKILL.md', 'README.md', 'CHANGELOG.md', 'LICENSE', 'references', 'scripts'];

function listPayloadFiles(dir, prefix = '') {
  const found = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const name = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = join(dir, entry.name);
    if (entry.isSymbolicLink()) {
      fail('W012', `vendored skill contains a symbolic link: ${name}`);
    } else if (entry.isDirectory()) {
      found.push(...listPayloadFiles(full, name));
    } else if (entry.isFile()) {
      found.push(name);
    } else {
      fail('W012', `vendored skill contains a non-file entry: ${name}`);
    }
  }
  return found;
}

let payloadRoot;
try {
  payloadRoot = lstatSync(payloadDir);
} catch (error) {
  fail('W012', `vendored skill directory is unavailable: ${error.message}`);
}
if (payloadRoot) {
  if (!payloadRoot.isDirectory() || payloadRoot.isSymbolicLink()) {
    fail('W012', 'vendored skill must be a real directory');
  } else {
    let expected = [];
    try {
      const tracked = execFileSync('git', ['ls-files', '-z', '--', ...payloadEntries], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      expected = tracked.split('\0').filter(Boolean);
    } catch (error) {
      fail('W012', `cannot enumerate tracked skill files; a Git checkout is required: ${error.message}`);
    }
    for (const required of payloadEntries) {
      if (!expected.some((name) => name === required || name.startsWith(`${required}/`))) {
        fail('W012', `tracked skill payload is missing ${required}`);
      }
    }
    let actual = [];
    try {
      actual = listPayloadFiles(payloadDir);
    } catch (error) {
      fail('W012', `cannot list vendored skill files: ${error.message}`);
    }
    const actualSet = new Set(actual);
    const expectedSet = new Set(expected);
    const repoReal = realpathSync(REPO_ROOT);
    for (const name of expected) {
      const parts = name.split('/');
      if (parts.some((part) => !part || part === '.' || part === '..')) {
        fail('W012', `invalid tracked skill path: ${name}`);
        continue;
      }
      if (!actualSet.has(name)) {
        fail('W012', `vendored skill file is missing: ${name}`);
        continue;
      }
      try {
        let source = REPO_ROOT;
        let linked = false;
        for (const part of parts) {
          source = join(source, part);
          if (lstatSync(source).isSymbolicLink()) {
            fail('W012', `tracked skill path contains a symbolic link: ${name}`);
            linked = true;
            break;
          }
        }
        if (linked) continue;
        const sourceStat = lstatSync(source);
        const sourceRel = relative(repoReal, realpathSync(source));
        if (!sourceStat.isFile() || sourceStat.isSymbolicLink()
          || sourceRel === '..' || sourceRel.startsWith(`..${sep}`) || isAbsolute(sourceRel)) {
          fail('W012', `tracked skill file is not a regular file inside the repository: ${name}`);
        } else if (!readFileSync(source).equals(readFileSync(join(payloadDir, ...parts)))) {
          fail('W012', `vendored skill differs from its tracked source: ${name}`);
        }
      } catch (error) {
        fail('W012', `cannot compare skill file ${name}: ${error.message}`);
      }
    }
    for (const name of actual) {
      if (!expectedSet.has(name)) fail('W012', `unexpected vendored skill file: ${name}`);
    }
  }
}

// --- W010 machine-specific absolute paths -----------------------------------
function walk(dir, out = []) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    // `.dev-notes` is provenance: excluded from npm "files" and allowed to cite
    // host paths as evidence. Everything shipped must stay portable.
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'dist' || entry.name === '.dev-notes') continue;
    if (entry.isSymbolicLink()) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (PATH_SCAN_EXT.has(extname(entry.name))) out.push(full);
  }
  return out;
}

for (const file of walk(ROOT)) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    continue;
  }
  for (const pattern of HOST_PATH_PATTERNS) {
    const match = text.match(pattern);
    if (match) {
      fail('W010', `${relative(ROOT, file)} contains a host-specific path: ${match[0]}`);
      break;
    }
  }
}

// --- report -----------------------------------------------------------------
if (violations.length === 0) {
  console.log('check-workspace: OK (%d packages verified)', Object.keys(EXPECTED).length);
  process.exit(0);
}

console.error('check-workspace: %d violation(s)', violations.length);
for (const v of violations) console.error(`  [${v.code}] ${v.message}`);
process.exit(1);
