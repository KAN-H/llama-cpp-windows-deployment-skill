# Developing the plugin suite

English | [中文](./DEVELOPING.zh.md)

Requires Node >= 20 and pnpm 11 (`packageManager: pnpm@11.9.0`). The build
scripts run on Windows (cmd.exe is used where a `.bat` toolchain script must
be called); the Node test suite is platform-neutral.

## Workspace layout

```text
plugin/
  package.json                 private root: check / smoke / test scripts
  pnpm-workspace.yaml          packages/*
  packages/
    llamacpp/                  @kan-h/dsh-llamacpp — plugin + standalone server
      index.js                 DSH extension: tools, routes, bundled skill provider
      client.js                panel UI (React via host; fetch only)
      clients/panel/locales/   zh.json / en.json (679 keys, 1:1)
      core/                    core.js, jobs/{runner,store}.js, routes/{registry,dispatch,match,guards}.js,
                               adapters/{dsh,standalone,static}.js
      lib/                     setup/*, metrics/*, launcher/hub/router helpers, i18n.js, skill-provider.js
      bin/serve.mjs            standalone entry
      skill/                   vendored copy of the public skill payload (byte-identical)
      README.md PRIVACY.md
    local-llm-shim/            @kan-h/dsh-local-llm-shim
    suite/                     @kan-h/dsh-llamacpp-suite (bundle only)
  tools/
    check-workspace.mjs        invariant gate (no dependencies; run before install)
    cleanroom-smoke.mjs        packaging-focused clean-room smoke
    extract-i18n.mjs           CJK literal scanner / rewrite helper
    pack-release.mjs           pack three tarballs, validate, write release-manifest.json
  ops/                         evidence capture helpers (screenshots/GIF)
  .dev-notes/                  spec.md, tickets.md, reviews (development only, never shipped)
```

## Commands

Run from `plugin/` unless noted:

```sh
node tools/check-workspace.mjs        # workspace invariants + W010/W012 gates
node tools/cleanroom-smoke.mjs        # 36 packaging/clean-room checks
pnpm -r test                          # all package test suites
pnpm test                             # check-workspace + all package suites
node tools/pack-release.mjs --out <dir>
```

Single package tests run from `packages/llamacpp/` with `node --test`; to
target files, pass absolute paths (on Windows `node --test <dir>` is treated
as a file path): `node --test (Get-ChildItem lib\metrics\*.test.js).FullName`.

### Acceptance tools

- `node tools/gpu-smoke.mjs --llama-server <llama-server.exe> --model <file.gguf>
  --port 18099 --guard-url <health-url> --report <out.json>` — isolated GPU
  smoke: starts its own server on a non-deployment port in a throwaway
  workdir, strips `LLAMA_*` variables (a user-level `LLAMA_API_KEY` would
  otherwise enable auth), sends one short chat request, collects `/metrics`
  and `/props` through `lib/metrics/collect.js`, stops only its own PID,
  checks VRAM release and port closure, verifies guard URLs are unchanged and
  deletes the workdir. Never touches the model file.
- `node tools/acceptance/wizard-e2e.mjs --root <fresh dir> --model <file.gguf>
  [--import-llama <binDir> | --download-llamacpp] --port 18099 --router-port 18082
  --report <out.json> [--cleanup-root]` — drives the standalone backend through
  the wizard HTTP API (state → detect → llama.cpp install/build → payload →
  model import → apply-update job → start-router → smoke → state files →
  service/stop → optional cleanup). Use `--download-llamacpp` in a clean VM
  (honours `LLAMACPP_GH_MIRROR`) or `--import-llama` for an offline check.
- `node tools/acceptance/verify-cleanup.mjs --absent <path>... --before-free
  <bytes> --after-free <bytes> --min-reclaim <size> --json <out.json>` — proves
  paths are gone and disk space was reclaimed; never deletes anything.
- `tools/acceptance/report-template.md` — per-run acceptance report with
  PASS / FAIL / UNVERIFIED buckets, evidence index, cleanup verification and
  private-environment non-interference checks.

### What the gates enforce

- **W010**: shipped files (all text extensions under `plugin/`, excluding
  `.dev-notes`, `node_modules`, `dist`) must not contain host-specific
  absolute paths (a Windows user-profile folder under `Users`, a developer
  checkout path, or a Linux home directory). Use placeholders such as
  `<launcherRoot>`.
- **W012**: every git-tracked skill payload file (`SKILL.md`, `README.md`,
  `CHANGELOG.md`, `LICENSE`, `references/`, `scripts/`) exists in
  `packages/llamacpp/skill/` and is byte-identical; no extra files are allowed.
  After editing a root skill file, copy it into `packages/llamacpp/skill/`
  before running the gate. This vendored directory is both the skill provider
  payload and the standalone install source.
- **i18n scan** (`packages/llamacpp/i18n.test.js`): `client.js` must contain
  no bare CJK string literals, zh/en dictionaries must have identical key sets
  all referenced by `client.js`, and English values must not contain CJK.
- **No install scripts** in publishable packages; `workspace:*` is only in
  `suite`, rewritten by `pack-release.mjs`.

## Extending

### Add or change a route

1. Add the spec to `core/routes/registry.js` (single source of truth for both
   DSH and standalone adapters). Keep `id`, `method`, `path`, `guard`
   (`read` / `action` / `none`) and the handler name.
2. Dispatch and auth are shared: `guard: 'action'` routes require the
   write/launch switches and, for risky writes, the one-time token pattern
   already used by parameter writes.
3. Export the handler from `core/core.js`; dependencies are injected through
   `createCore({ deps })` so tests can stub them.
4. Update `core/routes/registry.test.js` (route count/guards) and
   `packages/llamacpp/README.md`.

### Add a job kind

The job runner and on-disk store live in `core/jobs/{runner,store}.js`; the
kinds (`download-llamacpp`, `build-llamacpp`, `install-payload`,
`apply-update`) are wired in `core/core.js`. A job runs as a child process,
streams logs into `<userDataDir>/jobs/<id>/`, supports tree-kill cancel and is
recovered on restart by scanning the job store. Extend
`core/jobs/jobs.test.js` for new kinds.

### Metrics

`lib/metrics/prometheus.js` (parser + canonical names), `collect.js`
(`collectLiveMetrics` never throws, degrades with `unavailable: true`),
`overrides.js` (read-only read of launcher `preset-overrides.json`),
`store.js` (atomic JSONL append, 200/model cap, 20 MB cap, cumulative rollup
row), `compare.js` (`params` / `model` / `build` views). Changing the record
shape requires updating `buildMetricsRecord`, `compare.test.js` and the
Metrics section of `packages/llamacpp/README.md`.

### Setup / installer libraries

`lib/setup/` (`detect`, `toolchain`, `build`, `install-llamacpp`, `release`,
`payload`, `models`, `profile`, `router`, `state`) are pure Node modules with
injected probes so tests run without hardware. Real-machine notes:

- Node's `spawn('cmd.exe', ...)` escapes quotes by default; when the command
  line starts cmd, pass `windowsVerbatimArguments: true` and put the whole
  `call "<vcvars64.bat>" >nul && cmake ...` into a single argument after `/c`.
- `cudaArchitecture` accepts both `"12.0"` (compute capability) and `"120"`
  (CMake token) and returns `null` for `native`.
- CUDA builds are configured with `-G Ninja -DGGML_CUDA=ON
  -DCMAKE_CUDA_ARCHITECTURES=<arch>` and the produced `llama-server.exe`
  plus DLLs are copied to `<launcherRoot>`.

### UI / i18n

The panel is one `client.js` module using the host React and the plugin's
HTTP API only. Text uses `t('kNNN')`; add keys to both dictionaries (never
renumber existing keys). `tools/extract-i18n.mjs` can scan for bare CJK
literals (`node tools/extract-i18n.mjs <file>`); `--rewrite --out` is a
one-off migration helper. Backend-provided descriptive data (capabilities
notes, probe warnings, model notes, logs/docs) is shown as returned and is not
translated in the client — this is a known boundary.

## Manual DSH verification

1. `node tools/pack-release.mjs --out <tmp>/release`
2. Use an isolated `DSH_HOME` and an empty `USERPROFILE` (or empty cwd) so
   personal skills do not mask the bundled provider.
3. `dsh plugin --profile web add file:<tmp>/release/kan-h-dsh-llamacpp-0.1.0.tgz`
   (and the shim tarball if testing the shim; do not run the shim on a port
   already owned by a live private instance).
4. `dsh --profile web --dump-config` shows both rows.
5. `dsh --profile web --no-open --port <free>` → panel menu has "本地模型 /
   Local models"; the composer `/` catalog lists `llama-cpp-windows-deployment`
   sourced from the built-in provider.

## Release checklist

1. Update versions independently per package if needed (suite depends on
   exact `workspace:*`, rewritten at pack time).
2. Sync vendored skill (`SKILL.md`, `README.md`, `CHANGELOG.md` and payload).
3. `node tools/check-workspace.mjs && pnpm -r test && node tools/cleanroom-smoke.mjs`
4. `node tools/pack-release.mjs --out <dir>`; keep the generated
   `release-manifest.json` with the tarballs (sha256 + entry list).
5. Publish `@kan-h/dsh-llamacpp` and `@kan-h/dsh-local-llm-shim` first, then
   `@kan-h/dsh-llamacpp-suite`. Until the two leaf packages are public, the
   suite tarball cannot be installed offline (pnpm tries the registry for the
   `0.1.0` specs); install the two leaf tarballs directly instead.

## Known boundaries

- Server-supplied display strings are not localized (see UI / i18n).
- `*.test.js` files under `lib/` and `core/` are included in the packed
  tarball because the `files` whitelist lists whole directories.
- The three plugin packages are published on npm as `@kan-h/*@0.1.0`
  (2026-12-16); the skill itself is still distributed by Git checkout and
  bundled inside `@kan-h/dsh-llamacpp` under `skill/`.
