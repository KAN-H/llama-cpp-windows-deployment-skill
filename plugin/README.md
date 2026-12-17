# llama.cpp Windows deployment — DSH plugin suite & standalone Web UI

English | [中文](./README.zh.md)

This workspace packages the `llama-cpp-windows-deployment` skill for three ways
of use, from one core:

| Package | What it is |
| --- | --- |
| `@kan-h/dsh-llamacpp` | DSH plugin + standalone Web UI backend. Ships the full skill payload under `skill/` and registers `llama-cpp-windows-deployment` as a bundled DSH skill when the host has a `skills` service. |
| `@kan-h/dsh-local-llm-shim` | Loopback OpenAI-compatible bridge that keeps one stable model id (`local-auto`) while the llama.cpp Router swaps models underneath. |
| `@kan-h/dsh-llamacpp-suite` | Thin DSH bundle that depends on both packages and mounts both rows in one install. |

The same skill works **without** DSH or this plugin: see [standalone skill](#3-standalone-skill).

## Feature highlights

- **From-zero setup wizard** — environment check (GPU/driver, VC++ runtime, disk, ports) → install the latest
  llama.cpp Windows release (size + sha256 verified, optional GitHub mirror) or build from source (CUDA, VS 2022 +
  CMake + Ninja) or import an existing `llama-server.exe` → install the launcher payload (contract probe, backup,
  idempotent) → import GGUF models (shards, `mmproj`, MTP drafts validated) → generate `models-config.ini` →
  start the Router → run a real inference smoke test.
- **Router model management** — load / switch / wake / unload models without restarting the port; knows
  `sleeping` vs `unloaded`; wakes with one minimal request; stops only a process that passes all four ownership
  checks (name, exe path, `--port`, listening).
- **Parameters that cannot half-apply** — preview (never writes) → one-time token → write with backup → rebuild →
  automatic rollback (with forensic copy) on failure; red-line double-confirm; `apply --accept-new` second-click
  action; refresh-staleness is detected by content hash (`.last-apply.json`), not mtime alone.
- **Ops console** — diagnose, VRAM/parameter audit, ini diff, MTP draft audit, update preview (`--check`) and
  apply, launcher menu window, raw CLI output in collapsible sections.
- **Durable jobs** — persisted queue (`download-llamacpp`, `build-llamacpp`, `install-payload`, `apply-update`)
  with logs, cancel (process-tree kill) and restart recovery (`running` → `failed(interrupted)`).
- **Metrics & A/B compare** — Prometheus `/metrics` + `/props` + `/v1/models` live probe, response timings,
  VRAM and Windows commit, canonical `paramsHash`, JSONL store (200/model, ≤20 MB) and comparison API.
- **Fully bilingual UI** — 中文 / English (follow system, Chinese fallback). Both the panel dictionary and every
  server-side message the panel renders (errors, warnings, reasons, verdicts, capability tables, launcher
  parameter labels) are localized per request; switching language live refreshes the current view.
- **Three ways to use, one core** — DSH plugin (panel + shim + bundled skill in the session catalog), standalone
  Web UI (loopback + one-time token), or the plain skill payload.

## Screenshots

Captured in a clean Windows 11 VM during the v1 acceptance run (empty machine, self-provided GGUF, CPU build):

| Wizard — start | Router online, smoke test passed | Services |
| --- | --- | --- |
| ![wizard](./media/screenshots/01-wizard.png) | ![router + smoke](./media/screenshots/02-wizard-router-smoke.png) | ![services](./media/screenshots/03-services.png) |
| **Models** | **Ops** | **Mounted in DSH** |
| ![models](./media/screenshots/04-models.png) | ![ops](./media/screenshots/05-ops.png) | ![dsh panel](./media/screenshots/06-dsh-panel.png) |

![First-run wizard flow (8× speed)](./media/screenshots/wizard-flow.gif)

![DSH plugin flow: panel + skill catalog (2× speed)](./media/screenshots/dsh-flow.gif)

The bundled skill in the session catalog (type `/` in the composer):

![DSH skill catalog](./media/screenshots/07-dsh-skill.png)

## Install

### 1. DSH plugin (panel + shim + skill in the session catalog)

Install into a DSH profile (use an isolated `DSH_HOME` if you want a sandbox):

```sh
# one command brings panel + shim + bundled skill (published on npm)
dsh plugin --profile web add @kan-h/dsh-llamacpp-suite
```

> **npm:** `0.1.1` (2026-12-17) is the current release and includes the complete English UI
> (server-side messages) and this README refresh; `0.1.0` (2026-12-16) was the initial release.

From a source checkout (or to install the tarballs instead of the registry):

```sh
node tools/pack-release.mjs --out dist/release
dsh plugin --profile web add file:<abs-path>/kan-h-dsh-llamacpp-0.1.1.tgz
dsh plugin --profile web add file:<abs-path>/kan-h-dsh-local-llm-shim-0.1.1.tgz
```

`dsh plugin --profile <name> add ...` initializes the profile when needed,
adds the package to `dsh.profile.bundles`, and needs no build-script approval.
Check the composed tree with `dsh --profile web --dump-config`; the panel opens
from the "本地模型 / Local models" entry in the panel menu, and the skill appears
in the session skill catalog (type `/` in the composer).

DSH prerequisites (verified against `@deepseek-ai/dsh` 0.3.0-rc.3 on Windows):

- Node.js matching the DSH CLI's `engines` range. 0.3.0-rc.3 requires
  `^24.22.3 || >=26.13.1`; Node 22 starts but `dsh --version` prints nothing.
- `pnpm` on `PATH` (`npm i -g pnpm@11`). `dsh plugin ... add` forwards to
  pnpm and fails with "pnpm is not recognized" when it is missing.

Package-level configuration lives in `cordis.patch.yml` / your profile's
`cordis.patch.yml`. Both capability switches are **off** by default:

```yaml
- insert:
    - id: llamacpp
      name: '@kan-h/dsh-llamacpp'
      config:
        launcherRoot: '<launcherRoot>'   # folder holding llama-hub.bat and launcher/
        # empty launcherRoot falls back to the LLAMACPP_ROOT environment variable
        allowLaunch: true                # start/stop services, Router, inference smoke
        allowLauncherWrites: true        # payload install, parameter writes, apply-update
```

The package's `cordis.patch.yml` lists every supported key (`entryScript`,
`pythonPath`, `routerBase`, `shimStatusUrl`, `ports`, `routerApiKeyEnv`,
`timeoutMs`, `logFiles`, `logPath`).

### 2. Standalone Web UI (no DSH)

```sh
node packages/llamacpp/bin/serve.mjs --root <launcherRoot> --port 8099 \
  --allow-writes --allow-launch --data-dir <userDataDir>
```

The server binds loopback only, prints a one-time URL with a random token,
opens the browser and stores the token in `sessionStorage`. All routes and
capabilities are identical to the DSH panel. Omit `--allow-*` for a read-only
panel.

### 3. Standalone skill

Copy the repository's skill payload (root `SKILL.md`, `README.md`,
`CHANGELOG.md`, `LICENSE`, `references/`, `scripts/`) — or, from the packed
plugin, `node_modules/@kan-h/dsh-llamacpp/skill/` — into your agent's skills
directory as `llama-cpp-windows-deployment`. The skill works with the
llama.cpp launcher CLI alone; the plugin only adds the UI, jobs, metrics and
automation around it.

## First run (empty machine, self-provided GGUF)

1. Open the panel. With no `llama-server.exe` or no launcher payload it jumps
   to the **向导 / Setup** view automatically.
2. **Environment check** (`/setup/detect`): GPU/driver, VC++ runtime, disk,
   port occupancy, recommended CPU or CUDA build.
3. **Install llama.cpp**: downloads the latest prebuilt Windows release from
   GitHub Releases (checks size/sha256, extracts, verifies `--version` /
   `--help`). Set `LLAMACPP_GH_MIRROR` (e.g. `https://gh-proxy.com`) when
   GitHub is blocked; the Releases API and asset downloads both use it.
   Advanced: **build from source** with VS 2022 + CMake + Ninja (+ nvcc for
   CUDA, `-DGGML_CUDA=ON -DCMAKE_CUDA_ARCHITECTURES=<arch>`) or **import** an
   existing `llama-server.exe` folder.
4. **Install launcher payload**: copies the skill's `llama_hub.py`,
   `update_launchers.py`, templates and bat files into
   `<launcherRoot>/launcher/`. Preflight is read-only; applying is idempotent,
   refuses to overwrite changed files unless forced, and backs up first.
5. **Import model**: copies a `.gguf` (with shards, `mmproj`, MTP draft files)
   into the model folder; the source stays where it is.
6. **Generate config** (`apply-update` job): runs
   `llama_hub.py --fix-moe --accept-new --yes` and writes `models-config.ini`.
7. **Start Router** and run the **inference test**: starts `llama-server.exe
   --models-preset models-config.ini` on loopback, then sends one short chat
   request (decode/prefill timings + VRAM/commit are recorded in
   `<userDataDir>/metrics.jsonl`).
8. Optional: **DSH profile append** appends the two suite rows to
   `cordis.patch.yml` (dry-run first, backup to `.backups/`, verify, rollback on
   failure). Not needed for the standalone UI or the single-package install.

Job outputs, records and logs live under `<userDataDir>` (default
`<launcherRoot>/.llamacpp-panel`, override with `--data-dir`).

## Recent updates

- **Complete English UI (2026-12-17).** Server-produced messages — errors, warnings, freshness reasons,
  exit-code verdicts, capability tables, job progress and the launcher's tunable parameter labels — are now
  localized through `lib/msg.js` + `lib/server-en.json` (455 entries) and the `x-llamacpp-lang` request header.
  Switching language no longer leaves Chinese text in the panel; a source scan test fails on any untranslated
  server message.
- **Release hardening after independent code review.** Smoke test only accepts loopback `routerBase` (the Router
  API key can never be sent elsewhere); `downloadToFile` propagates write errors through `pipeline` instead of
  crashing; the Ops view gained the confirmation-gated **Accept new models and apply (`--accept-new`)** action;
  `update_launchers.py` writes `launcher/backup/.last-apply.json` so freshness is content-based after a fresh
  apply; IPv6 `::1` hosts are bracketed in health URLs; the menu-launch wrapper stays pure ASCII and passes paths
  through environment variables (non-ASCII deployment paths work).
- **DSH 0.3.0-rc.3 acceptance on a clean Windows 11 VM** (Node `^24.22.3 || >=26.13.1`, `pnpm` on `PATH`).
- **Published on npm (0.1.1, 2026-12-17):** `@kan-h/dsh-llamacpp`, `@kan-h/dsh-local-llm-shim`,
  `@kan-h/dsh-llamacpp-suite` — the first npm release that includes the complete English UI (server
  messages) and README refresh; `0.1.0` (2026-12-16) was the initial release.
- **Screenshots and GIFs** in this README come from the clean-VM acceptance recording (`media/screenshots/`).

## Management surface

- 9 panel views: Overview, Setup, Services, Models, Parameters, Ops, Docs, Logs,
  Settings — 36 HTTP routes; the original 19 legacy routes are unchanged.
- Router model management (load/switch/wake/unload), port ownership checks,
  verified stop, script menu launch.
- Parameter tuning: preview → one-time token → write with backup → rebuild
  (`apply update`) → rollback on failure.
- Durable jobs (`download-llamacpp`, `build-llamacpp`, `install-payload`,
  `apply-update`) with logs, cancel (process tree) and restart recovery.
- Metrics: Prometheus `/metrics` parser, `/props`, `/v1/models` status,
  response `timings`, canonical `paramsHash`, JSONL store (200/model, ≤20 MB,
  cumulative rollup), comparison API (`/metrics/compare`).
- Bilingual UI: panel dictionary in `clients/panel/locales/{zh,en}.json`
  (679 keys) + server message catalog `lib/server-en.json` (455 entries).

## Known boundaries

- Text emitted by the **launcher CLI itself** (raw command output in Ops, launcher log files, `MODELS.md` / docs
  content) and launcher-authored data (model notes in `preset-overrides.json`, menu item labels in the launcher
  registry, router-knob help) stay in the language the launcher wrote them in — they are data/content, not plugin
  UI strings. Everything the plugin renders around them is bilingual.
- Router-level parameter editing (`--router-params/--router-plan/--router-set`) requires a launcher payload that
  implements those flags; with the public payload the panel shows the incompatibility notice and per-model
  parameters keep working.

## Documentation

- [DEVELOPING.md](./DEVELOPING.md) — workspace layout, tests, invariants, release steps.
- [MIGRATION.md](./MIGRATION.md) — moving from a private plugin/skill install to the suite.
- [packages/llamacpp/README.md](./packages/llamacpp/README.md) — full route, job, metrics and install contract.
- [packages/llamacpp/PRIVACY.md](./packages/llamacpp/PRIVACY.md) — data, credentials and network behavior.
- `.dev-notes/2026-12-12-dsh-llamacpp-suite/` — specification and ticket status (development only, not shipped).

## License

MIT AND Apache-2.0 — see [LICENSE](./packages/llamacpp/LICENSE) and the root
repository `LICENSE`.
