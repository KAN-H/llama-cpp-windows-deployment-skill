# Acceptance report — <YYYY-MM-DD> — <commit / package version>

> One report per acceptance run. Keep evidence files next to the report (not in
> the repository: development evidence is kept outside the shipped tree).
> Never paste API keys or full private paths — use `<launcherRoot>`,
> `<dataDir>`, `<modelDir>` placeholders in shared copies.

## 1. Environment / 环境

| Item | Value |
| --- | --- |
| Machine / VM | <name, generation, RAM, vCPU> (hypervisor, OS build) |
| GPU / driver | <GPU model, VRAM, driver, CUDA/compute capability> |
| Disk free before / after | <GiB> / <GiB> |
| Network path | <direct GitHub / `LLAMACPP_GH_MIRROR=<mirror>`> |
| Node / Python / DSH | <versions> |
| Package / skill version | `@kan-h/dsh-llamacpp@<x>`, `SKILL.md v<y>`, payload hash `<…>` |
| Model (self-provided) | <file name, size, sha256> |
| Time window (UTC) | <start> → <end> |

## 2. Result summary / 结论汇总

| Bucket | Count | Meaning |
| --- | --- | --- |
| PASS / 通过 | <n> | Evidence below proves the expected outcome |
| FAIL / 失败 | <n> | Observed result differs; include error evidence |
| UNVERIFIED / 未验证 | <n> | Not exercised or environment cannot support it |

Overall verdict: **PASS / FAIL** (only PASS when FAIL = 0 and every
acceptance-critical item is PASS; UNVERIFIED items are listed explicitly).

## 3. Verified items / 通过项

| # | Area | Expected | Evidence | Result |
| --- | --- | --- | --- | --- |
| 1 | Environment detect | detects GPU/CPU, toolchain, ports, disk | `<json>` / screenshot | PASS |
| 2 | llama.cpp install or build | binary works (`--version` / `--help`) | `<json>` / screenshot | PASS |
| 3 | Launcher payload | preflight → install → contract compatible | `<json>` | PASS |
| 4 | Model import | `.gguf` copied, source unchanged | `<json>` | PASS |
| 5 | Config generation | `models-config.ini` written | `<json>` / file | PASS |
| 6 | Router start | `/health` ok on the chosen port | `<json>` | PASS |
| 7 | Inference smoke | reply received, timings recorded | `<json>` / screenshot | PASS |
| 8 | Metrics | record appended; compare responds | `<json>` | PASS |
| 9 | Management views | all 9 views render, language switch works | screenshots | PASS |
| 10 | DSH integration (if in scope) | panel entry + skill in catalog | screenshots | PASS / UNVERIFIED |
| 11 | Continuous recording | single unedited run from empty root | `<video>` | PASS |

## 4. Failed items / 失败项

| # | Area | Expected | Observed | Log / artifact |
| --- | --- | --- | --- | --- |
| — | — | — | — | — |

## 5. Unverified items / 未验证项

- <Item — reason (no GPU in VM, offline mirror, etc.) — follow-up ticket>

## 6. Evidence index / 证据清单

| Kind | File | Notes |
| --- | --- | --- |
| Video | `<name>.mp4` | continuous, <duration>, <resolution>, sha256 `<…>` |
| Screenshots | `<name>.png` ×N | one per view/step |
| JSON | `gpu-smoke.json` / `wizard-e2e.json` / `vm-final-checks.json` | raw tool output |
| Logs | `<name>.log` | server / job logs |

## 7. Cleanup verification / 清理核验

Command (from repository `plugin/`):

```sh
node tools/acceptance/verify-cleanup.mjs \
  --absent <tempRoot> --absent <dataDir> --absent <modelCopy> ... \
  --before-free <bytesBefore> --after-free <bytesAfter> --min-reclaim <size> \
  --json <cleanup-check.json>
```

Result: `verify-cleanup: PASS` — all listed paths absent, reclaimed
`<N> GiB` (≥ required `…`). Test software installed only for this run is
removed. For the reusable QA VM: the VM/VHDX itself is **kept** for future
runs; only software and projects installed inside the guest for this test is
removed.

| Path | Exists after cleanup | Notes |
| --- | --- | --- |
| `<launcherRoot>` | no | launcher payload, `models-config.ini`, imported model copy |
| `<dataDir>` | no | jobs, metrics, smoke.json, logs |
| `<installers / temp>` | no | downloaded zip/installer, model source copy |

## 8. Private environment non-interference / 私人环境未被改动

| Check | Result |
| --- | --- |
| Existing launcher dir / models untouched (mtimes/hashes compared) | PASS |
| Existing private services still healthy (guard URL status before = after) | PASS |
| No processes/ports left from the test (`llama-server`, standalone panel) | PASS |
| Private DSH plugin / deployed skill copies untouched | PASS / not applicable |

## 9. Notes & known boundaries / 备注与已知边界

- Launcher-owned data (CLI stdout, launcher logs, docs content, model notes in
  `preset-overrides.json`, registry menu labels, router-knob help) is shown as
  returned in the language the launcher wrote. Plugin UI strings and
  plugin-generated server messages are bilingual via `lib/msg.js` +
  `lib/server-en.json` (`x-llamacpp-lang`); verify a live language switch in
  Settings before signing off.
- `nvidia-smi` per-process VRAM can report `[N/A]` on Windows WDDM; total GPU
  memory before/during/after is the release check in that case.
- <other observations>
