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

From a source checkout (or to install the tarballs instead of the registry):

```sh
node tools/pack-release.mjs --out dist/release
dsh plugin --profile web add file:<abs-path>/kan-h-dsh-llamacpp-0.1.0.tgz
dsh plugin --profile web add file:<abs-path>/kan-h-dsh-local-llm-shim-0.1.0.tgz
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
- Bilingual UI (zh/en, system language, Chinese fallback) driven by
  `clients/panel/locales/{zh,en}.json` (679 stable keys).

## Documentation

- [DEVELOPING.md](./DEVELOPING.md) — workspace layout, tests, invariants, release steps.
- [MIGRATION.md](./MIGRATION.md) — moving from a private plugin/skill install to the suite.
- [packages/llamacpp/README.md](./packages/llamacpp/README.md) — full route, job, metrics and install contract.
- [packages/llamacpp/PRIVACY.md](./packages/llamacpp/PRIVACY.md) — data, credentials and network behavior.
- `.dev-notes/2026-12-12-dsh-llamacpp-suite/` — specification and ticket status (development only, not shipped).

## License

MIT AND Apache-2.0 — see [LICENSE](./packages/llamacpp/LICENSE) and the root
repository `LICENSE`.
