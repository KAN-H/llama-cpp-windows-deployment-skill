# @kan-h/dsh-llamacpp

Local models panel for llama.cpp on Windows: router model management,
parameter tuning with a preview step, install guidance, and run metrics.

This package is both a DSH plugin and, through the same core, the backend of a
standalone Web UI that runs without DSH.

## Status

v1 feature-complete, acceptance-verified (T01–T20) and published on npm as
`0.1.0` — @kan-h/dsh-llamacpp, @kan-h/dsh-local-llm-shim, @kan-h/dsh-llamacpp-suite
(see `../../.dev-notes/2026-12-12-dsh-llamacpp-suite/tickets.md`). The first-run
setup wizard (T11–T15) covers environment detection, prebuilt llama.cpp
download as a persisted job (or source build / import of an existing
`llama-server.exe` directory), launcher payload install with a contract probe,
GGUF model import, `apply-update` config generation, managed Router start and
a real inference smoke test. Profile append (`cordis.patch.yml`) is available
as an append-only dry-run/apply step.

The panel UI is **fully bilingual** (T07 + 2026-12-17 server localization; the
npm `0.1.0` package predates the 2026-12-17 server-message work — use a source
tarball until the next npm release):
`clients/panel/locales/{zh,en}.json` hold the 679 panel keys (fetched through
`GET /api/dsh-llamacpp/setup/i18n/:lang`); every server-produced message the
panel renders — errors, warnings, freshness reasons, exit-code verdicts, job
messages, capability tables and the launcher's fixed tunable labels — goes
through `lib/msg.js` (`L()`) with the English catalog `lib/server-en.json`
(455 entries), selected per request by the `x-llamacpp-lang` header (or
`?lang=`). Job handlers capture the submitter's language; switching language
in the panel refreshes the view. Scanner tests fail the build on a bare CJK
literal in `client.js` or an untranslated server message.

Metrics (T08–T10) are stored in `<userData>/metrics.jsonl` and compared through
`POST /api/dsh-llamacpp/metrics/compare`. A real CUDA source build (T14) was
verified on an RTX 5060 Ti (sm_120, `ggml-cuda.dll`). Packaging and the
bundled skill provider were verified in a real DSH web profile (T17) and on a
clean Windows 11 VM with @deepseek-ai/dsh 0.3.0-rc.3; the wizard was exercised
end to end on that VM (T19: real release download, Router start, inference
`OK`), and the isolated host GPU smoke (T20) passed with VRAM released
afterwards. Release hardening from an independent code review: loopback-only
smoke `routerBase`, `pipeline`-based download error propagation,
confirmation-gated `apply --accept-new`, content-hash freshness stamp
(`.last-apply.json`), bracketed IPv6 hosts, ASCII-safe env-passed launch
wrapper. See `../../.dev-notes/2026-12-12-dsh-llamacpp-suite/` for the
specification and ticket list. When the launcher explicitly rejects a required
structured parameter option, the panel reports an incompatible launcher rather
than a generic JSON error (`launcher_contract_old`, including the router-knob
flags).

## Installing into DSH and the skill catalog

The package ships the standalone skill payload under `skill/` (same bytes as
the skill repository root). When the host exposes the `skills` service the
plugin registers a bundled skill provider: `llama-cpp-windows-deployment`
(rank 600, `skill/` as its resource base, SKILL.md frontmatter stripped from
the loaded body). In a DSH web profile the skill appears in the session skill
catalog (the `/` menu) and the panel appears under the "本地模型" panel entry.
Hosts without a `skills` service still load the panel.

Install into an isolated or real DSH profile (published on npm as 0.1.0, which
predates the 2026-12-17 server localization — pack a source tarball for those):

```sh
# one command brings panel + shim + bundled skill
dsh plugin --profile web add @kan-h/dsh-llamacpp-suite
```

From a source checkout, pack the three publishable packages (rewrites
`workspace:*` to real versions, verifies tarball whitelists and the absence of
install scripts) and install the tarballs:

```sh
node tools/pack-release.mjs --out dist/release
dsh plugin --profile web add file:<path>/kan-h-dsh-llamacpp-0.1.0.tgz
dsh plugin --profile web add file:<path>/kan-h-dsh-local-llm-shim-0.1.0.tgz
```

`dsh plugin --profile web add` initializes the profile when needed, adds the
package to `dsh.profile.bundles`, and needs no build-script approval (none of
the three packages declares install/prepare scripts). Inspect the composed
tree with `dsh --profile web --dump-config`.

DSH prerequisites (verified against `@deepseek-ai/dsh` 0.3.0-rc.3 on a clean
Windows 11 VM): Node.js must match the DSH CLI's `engines` range (0.3.0-rc.3
requires `^24.22.3 || >=26.13.1`; Node 22 starts but prints nothing for
`dsh --version`), and `pnpm` must be on `PATH` because `dsh plugin ... add`
forwards to pnpm.

### Version matrix

| Dimension | Current value | Source |
| --- | --- | --- |
| `skillVersion` | v3.17.5 | root `SKILL.md` header |
| `suiteVersion` | 0.1.0 (each of the three packages versions independently) | `packages/*/package.json` |
| `payloadVersion` | hash of the shipped loader files (`.payload.json` records it at install time) | `lib/setup/payload.js` |
| `launcherContract` | probed by `llama_hub.py --help` (`--param-plan`, `--router-params`, ...) | `lib/router-knobs.js` |
| `llamaBuild` | from `llama-server.exe --version` / `/props build_info` | install record, metrics `build` |

## First-run wizard

The panel has a "向导" (setup) view and the same flow is available over HTTP:

| Step | Route | Notes |
| --- | --- | --- |
| Detect | `POST /api/dsh-llamacpp/setup/detect` | GPU/CUDA, VC++ runtime, disk, port occupancy, build recommendation |
| Install llama.cpp | `POST /api/dsh-llamacpp/setup/install-llamacpp` | Queues job `download-llamacpp`: latest GitHub Release with Windows assets, checks size/sha256, extracts `llama-server.exe`, verifies `--version`/`--help` |
| Build / import (optional) | `POST /api/dsh-llamacpp/setup/build-llamacpp` | Queues job `build-llamacpp`: VS 2022 + CMake + Ninja (+ nvcc for CUDA) or `importFrom` an existing bin directory |
| Payload | `POST /api/dsh-llamacpp/setup/install-payload` | No `apply` = dry-run plan; `apply: true` queues job `install-payload` (idempotent, conflict refuses unless `force: true`, backs up first) |
| Import model | `POST /api/dsh-llamacpp/setup/import-model` | `plan: true` previews; otherwise copies `.gguf` (plus shards/mmproj/draft) into the model dir |
| Config | `POST /api/dsh-llamacpp/jobs` `{kind:"apply-update"}` | `llama_hub.py --fix-moe --accept-new --yes` writes `models-config.ini` and launchers |
| Start Router | `POST /api/dsh-llamacpp/setup/start-router` | Needs `allowLaunch`; spawns `llama-server.exe --models-preset <ini>`, reuses a healthy Router |
| Smoke | `POST /api/dsh-llamacpp/setup/smoke` | Needs `allowLaunch`; loads the model and asks for a short chat reply |
| DSH profile | `POST /api/dsh-llamacpp/setup/profile-append` | Dry-run diff first; `apply: true` appends the two suite rows, backs up, re-parses and rolls back on failure |

`GET /api/dsh-llamacpp/setup/state` reports which step is next
(`install-llamacpp` → `install-payload` → `import-model` → `apply-update` →
`start-router` → `run-inference` → `ready`) plus the switches.

If GitHub is blocked on the user's network, set `LLAMACPP_GH_MIRROR` before
starting the server (for example `LLAMACPP_GH_MIRROR=https://gh-proxy.com`):
both the Releases API lookup and the asset downloads are then prefixed with
that mirror.

## Jobs

`GET /api/dsh-llamacpp/jobs`, `POST /api/dsh-llamacpp/jobs` (`kind` =
`download-llamacpp` | `build-llamacpp` | `install-payload` | `apply-update`),
`GET /jobs/:id`, `POST /jobs/:id/cancel`, `GET /jobs/:id/log?tail=N`.
Jobs persist under `<userData>/jobs/<id>.json|.log`; the same kind is
serialized; cancellation aborts the handler (process-tree kill); a job left
`running` across a restart becomes `failed(interrupted)` with its log kept.
Writes require `allowLauncherWrites`; Router start and smoke require
`allowLaunch`. User data defaults to `<launcherRoot>/.llamacpp-panel`
(`--data-dir <dir>` overrides it in standalone mode).

## Metrics

- `GET /api/dsh-llamacpp/metrics` — returns stored records (newest first), the
  JSONL summary (counts per model, byte size, cumulative rollup) and a live
  probe of `/props`, `/v1/models` (model status + args) and `/metrics`
  (Prometheus, `llamacpp:` / `llama_server_` prefixes). When the Router is
  unreachable the route still answers 200 with `live.unavailable: true`.
- `POST /api/dsh-llamacpp/metrics/compare` — `{ view: "params" | "model" |
  "build", model?, aKey?, bKey? }`; default view compares the two newest
  param sets (`paramsHash`) of the same model. Each diff carries `a`, `b`,
  `delta`, `pct`, `direction`, `better` and `regressed`; a metric missing on
  one side is listed in `pair.missing` with the side named and `delta: null`.
  Regressions (or records marked `negative`) set `negative: true` and
  `pair.flags`.
- A successful `POST /setup/smoke` records one entry in
  `<userData>/metrics.jsonl`: response `timings` (decode / prefill / draft
  acceptance), `nvidia-smi` VRAM and Windows commit size of
  `llama-server.exe`, canonical `paramsHash`, hardware, and a read-only link
  to `preset-overrides.json` → `tuning.measured` (that file is never
  modified). Rotation keeps at most 200 records per model and 20 MB in total,
  drops the oldest records and leaves one cumulative `rollup` line.

## Existing management surface

These endpoints require a compatible launcher and have not yet been verified
end to end with the launcher bundled in the public skill.

| Area | Behaviour |
| --- | --- |
| Status | Port probe, router `/health`, optional shim status, capability switches |
| Router | List, load, switch, unload and wake models without restarting the port |
| Parameters | Preview (never writes) → confirm → write → rebuild, with rollback on failure |
| Ops | Diagnose, audit, ini diff, draft audit, update preview and apply |
| Docs | Generated `models-config.ini` and the launcher docs, read-only |

## Standalone mode

The standalone server binds to loopback and requires a token for its API. Its
CLI generates a fresh token and prints a URL containing it; do not share that
URL. The browser moves the token into session storage and sends it only to the
same-origin panel API. Static assets do not require authentication. The panel
bundle is derived in memory, so serving it does not write into the installed
package. Background jobs run under `<data-dir>/jobs` and are recovered on
startup (`running` → `failed(interrupted)`).

Launcher writes are disabled by default. To enable parameter and update
writes for the selected launcher directory, start the CLI with
`--root "<launcher-root>" --allow-writes`. Starting services remains a
separate opt-in, `--allow-launch`. Use a compatible launcher and review the
preview before confirming a write.

## Configuration

See `cordis.patch.yml`. Two switches are off by default:

- `allowLaunch` registers `llamacpp_launch` and enables start/switch/wake/stop.
- `allowLauncherWrites` enables `--yes` and parameter writes.

`launcherRoot` is the only required value. Leave it empty to read
`LLAMACPP_ROOT`; if neither is set the tools answer with a readable error rather
than guessing a path.

## Tests

```bash
pnpm test
```

The tests use temporary directories, fake router services and ephemeral
loopback ports; they do not require Python or a running llama-server.

## Bundled skill and licenses

`skill/` contains the public skill payload, including `SKILL.md` and its
Apache-2.0 license. It remains usable as a standalone skill; the wizard's
payload step copies its launcher scripts into `<launcherRoot>/launcher/`, and
the optional profile step appends the suite rows to a DSH profile
(`cordis.patch.yml`). The panel package declares MIT, and its bundled React
distribution includes its MIT license under `clients/panel/vendor/`.

## Boundaries

- Never kills a process by name or port; stopping requires a verified owner
  (process name, executable path, `--port`, and the port actually listening).
- Never prints an API key. Router keys are read from the DSH credentials
  service or the environment and only ever travel in a request header.
- Does not run `--write-docs`: that path writes a plaintext API key into
  `launcher/docs/*.md`.
