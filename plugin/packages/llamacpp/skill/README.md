# llama.cpp Windows Deployment Skill 🚀

> An AI Agent skill for deploying, optimizing, and managing llama.cpp on Windows — covering Router Mode multi-model routing, Gemma 4 / Qwen / Phi-4 deployment, QAT–MTP inference optimization, **GSQ-RCO non-uniform quant tuning**, GPU VRAM budgeting, CPU memory-constrained scenarios, and WSL2 agent integration.

[![Apache 2.0 License](https://img.shields.io/badge/license-Apache%202.0-blue.svg)](LICENSE)

---

## 📦 What's Included

| File | Description |
|------|-------------|
| [`SKILL.md`](./SKILL.md) | Main skill file — activated by Agent on demand (v3.18.0, llama.cpp b10056 – b13810) |
| [`plugin/`](./plugin/README.md) | **DSH plugin suite & standalone Web UI** — panel, first-run wizard (download/build llama.cpp, payload, models, Router, smoke), jobs, metrics, fully bilingual UI (English + 中文, including server messages); see [English](./plugin/README.md) / [中文](./plugin/README.zh.md) |
| **[`references/INDEX.md`](./references/INDEX.md)** | **Quick index** — session logs / guides / assets, plus the **authoritative code-path table** |
| [`references/assets/gemma4-menu-scripts.bat`](./references/assets/gemma4-menu-scripts.bat) | Full 10-option Gemma 4 launch menu (Q5/Q8, QAT, MTP, 26B-A4B) |
| [`references/assets/qwen-scripts.bat`](./references/assets/qwen-scripts.bat) | Qwen 3-tier deployment scripts (bare / external draft / built-in MTP) |
| [`references/assets/preset-templates.json`](./references/assets/preset-templates.json) | Preset templates for 7 deployment scenarios |
| [`references/assets/start-CPU-Toolcall-Launcher.bat`](./references/assets/start-CPU-Toolcall-Launcher.bat) | CPU-only tool-calling launcher (`-ngl 0`, 128K ctx, 8-model menu) |
| [`references/assets/router-mode-preset.bat`](./references/assets/router-mode-preset.bat) | Router Mode launcher — `--models-preset` variant (per-model overrides) |
| [`references/assets/router-mode-simple.bat`](./references/assets/router-mode-simple.bat) | Router Mode launcher — `--models-dir` simple variant |
| [`references/assets/model-profiles.json`](./references/assets/model-profiles.json) | Curated model parameter knowledge base (19 profiles, 4 with structured `moe` blocks, verified levels; includes `qwen4-moe` with `arch`/`tuned_params`) |
| [`references/sessions/20260803-session-experience.md`](./references/sessions/20260803-session-experience.md) | Benchmark data: Qwen3.6-27B 64K tuning, CPU toolcall, 11/11 tool matrix, BAT encoding |
| [`references/sessions/20260805-session-experience.md`](./references/sessions/20260805-session-experience.md) | Reasoning control (anti-deadloop, `--reasoning-budget`) & GBK safe editing |
| [`references/sessions/20260806-session-experience.md`](./references/sessions/20260806-session-experience.md) | 26B MTP draft: official Q8_0 vs third-party Q4_0 diagnosis |
| [`references/sessions/20260816-session-experience.md`](./references/sessions/20260816-session-experience.md) | `--fit` auto-offload (7x speedup), CPU toolcall new models, GBK recovery SOP |
| [`references/sessions/20260829-session-experience.md`](./references/sessions/20260829-session-experience.md) | Qwen3.8-27B tuning, long-session validation SOP, updater fixes, WSL/VS Code `ECONNREFUSED` |
| [`references/guides/20260913-moe-offload-community-research.md`](./references/guides/20260913-moe-offload-community-research.md) | MoE offload: community state of the art, per-layer expert skew, the `-ub` prefill lever |
| [`references/sessions/20260913-session-experience.md`](./references/sessions/20260913-session-experience.md) | `--fit` ⟂ `--n-cpu-moe` (revised 2026-11-15), `-ub` clamping, GGUF tensor-table parsing, regression methodology |
| [`references/sessions/20261012-qwen38-gsqrco-27b-tuning-report.md`](./references/sessions/20261012-qwen38-gsqrco-27b-tuning-report.md) | **GSQ-RCO 27B full tuning report** + raw data (`_q6_results.json` ×18, `_q6_metadata.json` snapshot) |
| [`references/sessions/20261115-v1-upgrade-moe-cache-report.md`](./references/sessions/20261115-v1-upgrade-moe-cache-report.md) | **v1.0.0 upgrade + MoE expert cache report** — real gain 0–6.5% (not 2.2×), cache hurts (-31%…-41%), only ~204 MiB headroom at 262K, 34-vs-36 CPU experts cross-over test |
| [`references/guides/first-time-setup.md`](./references/guides/first-time-setup.md) | **First-time setup** — get llama.cpp release (asset selection) → get models (HF/ModelScope) → self-check → first smoke test |
| [`references/guides/mtp-head-grafting.md`](./references/guides/mtp-head-grafting.md) | **Built-in MTP head grafting** — full GGUF surgery, four traps, verification protocol |
| [`references/guides/qwen38-gsqrco-27b-tuning.md`](./references/guides/qwen38-gsqrco-27b-tuning.md) | **GSQ-RCO tuning dossier** — KV ladder, the CPU-offload cliff (-48%), final dual profiles |
| [`references/guides/qwen4-35b-a3b-tuning.md`](./references/guides/qwen4-35b-a3b-tuning.md) | **Qwen4-35B-A3B (qwen4exp) 16GB dossier** — engram shard, embedded MTP, **champion (12-31) n32+MTP4+t24 = 92.1@45K / 85.6@190K / 100.7@8K (single shot)**, moe-cache quadruple death sentence, engram Q8_0 lock law (§3.7), long-session decay anatomy (§3.8), `parallel 1` red line (#33673) |
| [`references/guides/version-upgrade-and-vram-budget.md`](./references/guides/version-upgrade-and-vram-budget.md) | **Upgrade & VRAM headroom playbook** — read the `will leave X >= 2129 MiB` fit verdict, 3-tier headroom gate, upgrade acceptance + rollback, interleaved A/B protocol |
| [`scripts/detect.ps1`](./scripts/detect.ps1) | Automated environment diagnostics (PowerShell) |
| [`scripts/detect.py`](./scripts/detect.py) | Cross-platform diagnostics (Python 3.7+, Windows/Linux/macOS) |
| [`scripts/moe_bench.ps1`](./scripts/moe_bench.ps1) | **Isolated MoE benchmark harness** — short / 12K-long (prefill + prefix-cache reuse + answer + image) / tool-call modes; prints the fit verdict; four resource gates, stops only its own PID |
| [`scripts/router_args_probe.ps1`](./scripts/router_args_probe.ps1) | **Effective-args probe** — ask a running Router what `--parallel` / `--n-cpu-moe` it actually rendered (CLI overrides presets); redacts api keys, read-only |
| [`scripts/vision_probe.py`](./scripts/vision_probe.py) | **Vision size probe** — how large an image can this model take? Ladder of noise PNGs → image tokens / wall time / VRAM / whether the server dies; stdlib only |
| [`scripts/router_knobs.py`](./scripts/router_knobs.py) | **Router-level flag editor** — change `--sleep-idle-seconds` / `-t` / `-np` in a router `.bat` without breaking it: ASCII-strict, keeps EOL and ` ^`, asserts a single occurrence, no-op when unchanged, syncs the `[router-knobs]` marker. NOTE: since v1.1.1 `--load-mode` belongs in the preset `[*]`, not the router CLI |
| [`scripts/commit_probe.py`](./scripts/commit_probe.py) | **Host commit probe** — the *other* memory wall: prints commit limit/used/free (physical + pagefile) and per-process private commit, then judges `--cache-ram` + `--ctx-checkpoints` against it. `--budget` for a dry verdict, `--sample` to catch the peak during a long session; stdlib only |
| [`scripts/auth_diag_proxy.py`](./scripts/auth_diag_proxy.py) | **401 source finder** — stdlib reverse proxy that logs the IP / class (local / LAN / external) / User-Agent / key fingerprint the server omits; `--scan` replays an existing log, `--port 8092` catches it live. Portable: `--root` / `--key-file` / `--log-file` |
| [`scripts/rotate_api_key.py`](./scripts/rotate_api_key.py) | **API key rotation** — `--show` / `--check` / `--harden` / `--new-key` / `--scope all`; writes the one key file, scrubs surviving literals, keeps the env var in sync, and locks the file down to the owner + SYSTEM with `icacls` (Windows `chmod 0600` is a no-op). Portable: `--launcher-dir` / `--root` / `--key-file` / `--no-regen`; regeneration uses the current interpreter, no `.venv` assumption |
| [`references/sessions/20261204-longctx-oom-commit-report.md`](./references/sessions/20261204-longctx-oom-commit-report.md) | **Long-session OOM is commit, not VRAM** — `ggml_cuda_copy_tensor_n` + `-1073740791` diagnosis, the 10.1 GiB default host budget vs 2.2 GiB real headroom, `1024 / 8` fix with A/B numbers, four invariants |
| [`references/sessions/20261205-qwen4-35b-a3b-tuning-report.md`](./references/sessions/20261205-qwen4-35b-a3b-tuning-report.md) | **Qwen4-35B-A3B rollout + new-arch intake** — shard-2 engram, neighbour-profile trap, CLI `--load-mode` precedence, `[*] n-gpu-layers` vs `--fit`, 5 root causes |
| [`references/sessions/20261231-qwen4-100tps-sprint-report.md`](./references/sessions/20261231-qwen4-100tps-sprint-report.md) | **Qwen4-35B UD3.5 100 t/s sprint** — 11-state ledger, champion n32+MTP4+t24 (100.7@8K single-shot / 92.1@45K / 85.6@190K, +43% vs long-session ~60), moe-cache quadruple death sentence (-49%/-58%), engram Q8_0 lock law (Q5 engram -29%@45K, Q5 full package 19 t/s), preset→ini override mechanism, HDD model-load IO freeze |
| [`references/sessions/20261201-launcher-tuning-ui-report.md`](./references/sessions/20261201-launcher-tuning-ui-report.md) | **Turning parameters into UI knobs** — the preset / Router / client three-layer precedence, 9 real bugs found while wiring it, byte-level `.bat` editing rules, a 10-item checklist for adding a tunable |
| [`references/sessions/20261130-qwen36-q8-mtp-vision-report.md`](./references/sessions/20261130-qwen36-q8-mtp-vision-report.md) | **Qwen3.6-35B-A3B UD-Q8_K_XL 262K + MTP + vision on 16GB** — `spec-draft-n-ubatch` free VRAM, MoE n-max 2 optimum, n-cpu-moe wall 34, image-token OOM wall |
| [`scripts/launcher_gen/`](./scripts/launcher_gen/README.md) | **Launcher ecosystem generator** — scans models, renders 3 menu `.bat` launchers + `models-config.ini`; portable via `LAUNCHER_DIR` / `CHAT_DIR`; `--arch-probe` / `--add-model` for onboarding a new architecture |
| [`scripts/mtp_graft.py`](./scripts/mtp_graft.py) | MTP head grafting tool — self-contained GGUF surgery with 12 gates (`--check` / `--go` / `--audit`) |
| [`scripts/q6-tuning/`](./scripts/q6-tuning/README.md) | **Q6 probe set** — metadata / single-config probe / multi-turn / apply / regression gates (portable) |
| [`scripts/qwen4-tuning/`](./scripts/qwen4-tuning/README.md) | **Qwen4 probes + raw data** — portable `--moe-cache-mib` A/B (two rounds, reverse order, VRAM peak sampling); the 2026-12-05 run shows the cache still costs 14–30% decode at 64K with ~7 GiB free, and 3000 MiB is worse than 4000; 12-31 adds `decode_sweep.py` multi-state driver + 11-state snapshot (moe-cache -49%/-58% quadruple death sentence, champion n32+MTP4 = 92.1@45K) |
| [`scripts/tests/test_scan_shards.py`](./scripts/tests/test_scan_shards.py) | **Split-shard & profile gates** (10 cases) — `-00002-of-00002.gguf` must stay a shard and never become a second model; the `arch` hard gate must reject a sibling family's profile; bundled profiles must resolve without a local copy |
| [`scripts/tests/test_mtp_graft.py`](./scripts/tests/test_mtp_graft.py) | Grafting gate tests — 17 cases (1 positive + 16 negative), sub-second, no real model needed |

## 🧩 DSH Plugin & Standalone Web UI

The same skill ships three ways from one core:

| Way | Start with |
|------|-----------|
| **DSH plugin** | `dsh plugin --profile web add @kan-h/dsh-llamacpp-suite` — panel + `local-auto` shim + the skill in the session catalog (on npm) |
| **Standalone Web UI** | `node plugin/packages/llamacpp/bin/serve.mjs --root <launcherRoot> --allow-writes --allow-launch` |
| **Skill only** | copy the root payload (`SKILL.md`, `references/`, `scripts/`, …) into your agent’s skills directory as `llama-cpp-windows-deployment` |

> npm `0.1.1` (2026-12-17) is the current release and includes the complete English UI (server messages) and this README refresh; `0.1.0` (2026-12-16) was the initial release.

**What the panel gives you:** a from-zero wizard (environment check → download/verify the latest llama.cpp Windows release or build CUDA from source → launcher payload → import GGUF → generate config → start Router → real inference test), Router model load/switch/wake/unload without restarting the port, safe parameter tuning (preview → one-time token → backup → rebuild → automatic rollback), an ops console (diagnose / audit / ini diff / draft audit / preview / apply), durable jobs with logs and cancel, metrics with A/B compare, and a fully bilingual **中文 / English** UI. Recent updates: complete English localization of server messages, post-review hardening (`--accept-new` action, content-hash freshness, loopback-only smoke, IPv6, ASCII-safe launch wrapper), and DSH 0.3.0-rc.3 acceptance on a clean Windows 11 VM.

![First-run wizard](https://raw.githubusercontent.com/KAN-H/llama-cpp-windows-deployment-skill/main/plugin/media/screenshots/01-wizard.png)

*First-run wizard in a clean Windows 11 VM — empty machine, self-provided GGUF, CPU build. More screenshots and the GIF flows: [plugin/README.md](./plugin/README.md#screenshots).*

DSH prerequisites: Node `^24.22.3 || >=26.13.1` and `pnpm` on `PATH`. Full install/config, prerequisites and the management surface: [plugin/README.md](./plugin/README.md) · [中文](./plugin/README.zh.md) · [DEVELOPING.md](./plugin/DEVELOPING.md) · [MIGRATION.md](./plugin/MIGRATION.md).

## 🎯 When to Use

- Deploying `llama.cpp` as a service on Windows
- Configuring **Router Mode** for multi-model switching
- Optimizing **GPU inference** (RTX 5060 Ti 16GB / Blackwell)
- Running models in **CPU-only** memory-constrained environments
- Setting up **MTP speculative decoding** (Gemma 4 / Qwen3.6 / Qwen4 embedded head)
- Deploying **Qwen4-35B-A3B** (`qwen4exp`, engram on SSD, 262K on 16GB)
- **Onboarding a new architecture** with new flags (arch probe → Auto layout → tune)
- Tuning **GSQ-RCO non-uniform quant** models (dense + MTP, incl. the CPU-offload cliff)
- Migrating between **Gemma 4 ↔ Qwen** model families
- Troubleshooting **OOM** (VRAM **and** host commit), connection issues, or parameter mismatches

## 🧰 Prerequisites

- **Windows 10/11** (64-bit) with or without WSL2
- **llama.cpp** precompiled package (`b10056 – b13267+`)
- **NVIDIA GPU** with driver ≥ 610.47 (for GPU offloading)
- **GGUF models** — standard, QAT-UD, or MTP variants
- **PowerShell + CMD** environment

## 🚀 Quick Start

```batch
:: 1. Set your paths
set LLAMA_CPP_DIR=C:\path\to\llama.cpp
set MODELS_CHAT_DIR=C:\path\to\models\chat

:: 2. Start Router Mode
cd /d %LLAMA_CPP_DIR%
llama-server.exe --models-dir %MODELS_CHAT_DIR% --host 0.0.0.0 --port 8080 -fa on -c 8192 -np 1 -t 16
```

Or run the diagnostics script first:
```powershell
.\scripts\detect.ps1 -llamaDir "C:\llama.cpp" -modelsDir "C:\models"
```

## 📖 Agent Integration

This skill is designed as an **AI Agent skill** (VS Code / GitHub Copilot). Install it into your agent's skill directory and it will be auto-discovered for relevant tasks.

**User-level (recommended)**: `~\.agents\skills\llama-cpp-windows-deployment\SKILL.md`
**Project-level (if your setup supports project skills)**: `.github/skills/llama-cpp-windows-deployment/SKILL.md`

## 🏷️ Topics

This repo is tagged with topics such as `llama-cpp`, `local-llm`, `agent-skills`, `claude-skills`, `llm-inference`, `llama-cpp-mtp`, `speculative-decoding`, `ai-agents`, `local-ai`, `windows` — see the GitHub repo page for the full list.

---

**Built from real-world RTX 5060 Ti 16GB + Intel U7 270K deployment experience.**

For version history, see [CHANGELOG](./CHANGELOG.md). Apache License 2.0 — see [LICENSE](./LICENSE).
