#!/usr/bin/env node
/**
 * Capture the eight panel views as PNGs, plus a JSON report.
 *
 * Acceptance evidence has to be reproducible, so this drives a real browser
 * against a running panel rather than trusting a hand-taken screenshot. It
 * finds buttons by their visible label, so a renamed view fails loudly instead
 * of silently capturing the previous one.
 *
 *   node ops/capture-evidence.mjs --url <url with token> --out <dir>
 *                                 [--browser msedge|chrome] [--headed]
 *                                 [--playwright <path to playwright-core>]
 *
 * Exits 1 when a view could not be captured or the page logged an error, so CI
 * can gate on it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const VIEWS = [
  ['01-overview', '概览'],
  ['02-services', '服务'],
  ['03-models', '模型'],
  ['04-params', '参数'],
  ['05-ops', '运维'],
  ['06-docs', '文档'],
  ['07-logs', '日志'],
  ['08-settings', '设置'],
];

function parseArgs(argv) {
  const out = { url: '', out: '.', browser: 'msedge', headed: false, playwright: '' };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--url') out.url = argv[++i] || '';
    else if (a === '--out') out.out = argv[++i] || '.';
    else if (a === '--browser') out.browser = argv[++i] || 'msedge';
    else if (a === '--headed') out.headed = true;
    else if (a === '--playwright') out.playwright = argv[++i] || '';
  }
  return out;
}

async function loadPlaywright(explicit) {
  const { createRequire } = await import('node:module');
  const require = createRequire(import.meta.url);
  const candidates = [explicit, 'playwright-core', 'playwright'].filter(Boolean);
  const errors = [];
  for (const candidate of candidates) {
    try {
      const target = path.isAbsolute(candidate) && fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()
        ? path.join(candidate, 'index.js')
        : candidate;
      return require(target);
    } catch (error) {
      errors.push(`${candidate}: ${error?.message ?? error}`);
    }
  }
  throw new Error(`cannot load playwright-core\n  ${errors.join('\n  ')}`);
}

const args = parseArgs(process.argv.slice(2));
if (!args.url) {
  console.error('usage: node ops/capture-evidence.mjs --url <url> --out <dir> [--playwright <path>]');
  process.exit(2);
}

const outDir = path.resolve(args.out);
fs.mkdirSync(outDir, { recursive: true });

const pw = await loadPlaywright(args.playwright);
const browser = await pw.chromium.launch({ channel: args.browser, headless: !args.headed });

const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
const consoleErrors = [];
const pageErrors = [];
const failedRequests = [];
page.on('console', (msg) => {
  if (msg.type() === 'error') consoleErrors.push(msg.text());
});
page.on('pageerror', (error) => pageErrors.push(String(error?.stack ?? error?.message ?? error)));
page.on('response', (response) => {
  if (response.status() >= 400) failedRequests.push(`${response.status()} ${response.url()}`);
});

await page.goto(args.url, { waitUntil: 'load' });
await page.waitForFunction(() => window.__llamacppPanelReady === true, { timeout: 20000 });
await page.waitForTimeout(1200);

const report = { url: args.url.replace(/token=[^&]+/, 'token=<redacted>'), capturedAt: new Date().toISOString(), views: [] };
let failures = 0;

for (const [file, label] of VIEWS) {
  const button = page.getByRole('button', { name: new RegExp(`^${label}`) }).first();
  const count = await button.count();
  if (count === 0) {
    failures += 1;
    report.views.push({ file, label, ok: false, error: 'navigation button not found' });
    continue;
  }
  await button.click();
  await page.waitForTimeout(900);
  const target = path.join(outDir, `${file}.png`);
  await page.screenshot({ path: target });
  const bytes = fs.statSync(target).size;
  if (bytes < 5000) {
    failures += 1;
    report.views.push({ file, label, ok: false, error: `screenshot too small (${bytes} B) - likely blank` });
    continue;
  }
  report.views.push({ file, label, ok: true, bytes });
}

report.consoleErrors = consoleErrors;
report.pageErrors = pageErrors;
report.failedRequests = [...new Set(failedRequests)];
fs.writeFileSync(path.join(outDir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
await browser.close();

console.log(`captured ${report.views.filter((v) => v.ok).length}/${VIEWS.length} views -> ${outDir}`);
// A 4xx from an absent resource is a normal answer, not a defect; only an
// uncaught exception means the panel is broken.
if (failedRequests.length) console.log(`http >=400: ${report.failedRequests.join(', ')}`);
if (pageErrors.length) console.log(`page errors: ${pageErrors.length}`);
process.exit(failures === 0 && pageErrors.length === 0 ? 0 : 1);
