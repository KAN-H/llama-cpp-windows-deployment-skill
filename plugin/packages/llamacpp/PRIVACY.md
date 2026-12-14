# Privacy

## What is stored

All plugin state lives under `<userDataDir>` (default:
`<launcherRoot>/.llamacpp-panel`; override with `--data-dir` or the
`userDataDir` config):

- `jobs/<id>.json` and `jobs/<id>.log` — durable job state and the process
  output of installer/build/payload/apply jobs, recovered on startup
  (`running` becomes `failed(interrupted)`).
- `metrics.jsonl` — inference metric records written by the smoke test (and
  any caller appending to the store): timestamp, model name, `paramsHash`,
  `build`, hardware summary (GPU name, driver version, CPU, RAM), context/KV
  sizes, MTP setting, decode/prefill throughput, draft acceptance, VRAM and
  commit usage, source, optional note/negative flag, and optional `measured`
  cross-reference read from the launcher's `preset-overrides.json`. Prompt and
  reply text are **not** stored in metrics. The file is capped at 200 records
  per model and 20 MB overall, oldest records trimmed into a cumulative
  `rollup` line.
- `smoke.json` — last inference smoke result: `ok`, `model`, the short reply
  text, elapsed milliseconds and timestamp.
- `install-record.json` — files placed into `<launcherRoot>` with size/sha256
  so later runs can distinguish installed files from user-edited ones.
- `router.json` — small router convenience state (selected model / last
  switch).
- `panel.log` and `panel.log.1` — when a log path is configured (standalone
  sets one by default; the DSH row only when `logPath` is set). Lines contain
  timestamp, action name, exit code, elapsed time, model id and first error
  line, are passed through secret redaction, and roll over at 2 MB.
- The bundled skill provider reads `skill/SKILL.md` from the installed package
  and serves it locally; it writes nothing.

## Credentials and prompts

The router key can come from the DSH credentials service, a process
environment variable (default name `LOCAL_LLM_8082_API_KEY`) or configuration.
It is sent only as an authorization header. Known router keys are removed from
router results and common secret formats are redacted from other output;
pattern-based redaction cannot guarantee removal of every secret that might
appear in external logs. Review output before sharing it.

- The model "wake" action sends a single-character prompt with `max_tokens: 1`
  and returns timing and token counts rather than the response text.
- The standalone inference smoke test sends one chat completion to the Router
  (`messages: [{role: 'user', content: 'Reply with the single word: OK'}]`,
  `max_tokens: 8`, `temperature: 0`). The reply is stored in `smoke.json` as
  described above.
- The suite never runs `llama_hub.py --write-docs` (which would write a
  plaintext API key into `launcher/docs/*.md`) and never prints API keys.

The upstream server may have its own logging policy.

## Network

- The standalone UI listens on loopback (`127.0.0.1` or `::1`) only and
  requires the per-start token for API calls. Router and shim endpoints default
  to loopback, but can be configured to use other HTTP hosts.
- **Download installer**: queries the GitHub Releases API and downloads a
  Windows llama.cpp asset. Set `LLAMACPP_GH_MIRROR` to route both API and
  asset requests through a mirror. No telemetry is sent.
- **Source build**: runs local toolchain commands (VS 2022 `vcvars64.bat`,
  CMake, Ninja, `nvcc` when CUDA is selected) against a local checkout chosen
  by the user; it does not fetch source code itself.
- The VC++ Redistributable hint includes a Microsoft `aka.ms` link; opening or
  running it is a user action outside the plugin.
- **Profile append**: after a dry-run, writes to the `cordis.patch.yml` path
  the user supplies, keeps a copy under `.backups/`, verifies by re-parsing
  and restores the backup on failure. It never edits other profile files.
- **System probes**: `nvidia-smi --query-compute-apps` (VRAM per
  `llama-server` process) and a PowerShell `Get-Process llama-server` query
  (private commit size). Results contain numbers only; failures yield `null`.
- Probe/detect reads local files (GPU driver, toolchain versions, disk space,
  port occupancy) and never uploads them.

## Removal

Delete `<userDataDir>` (all files listed above). Uninstalling the bundle does
not delete the launcher directory, `models-config.ini`, model files or the
separate launcher repository it manages.

---

## 中文摘要

- **本地存储**：全部位于 `<userDataDir>`（默认 `<launcherRoot>/.llamacpp-panel`，可用
  `--data-dir` / `userDataDir` 覆盖）：`jobs/`（作业状态与日志）、`metrics.jsonl`
  （推理指标，不含 prompt/回复正文；每模型 200 条、总量 20 MB，旧记录折叠为 rollup 行）、
  `smoke.json`（最近一次推理测试含回复短文本）、`install-record.json`（安装文件哈希）、
  `router.json`、`panel.log`（配置后写入，脱敏，2 MB 滚动）。内置技能 provider 只读包内
  `SKILL.md`，不写盘。
- **凭据**：Router key 来自 DSH 凭据服务、环境变量（默认 `LOCAL_LLM_8082_API_KEY`）或配置，
  只放在 Authorization 请求头；输出经脱敏，但正则脱敏无法保证清除外部日志中的所有秘密。
  套件绝不打印 key，也不运行会写入明文 key 的 `--write-docs`。
- **请求**：唤醒模型发送 `max_tokens: 1` 的单字符提示，只返回计时与 token 数；推理冒烟测试发送一条
  `Reply with the single word: OK`（`max_tokens: 8`、温度 0）并把回复存入 `smoke.json`。
- **网络**：独立 UI 只监听回环并校验一次性令牌；下载安装器访问 GitHub Releases API 与资产
  （可用 `LLAMACPP_GH_MIRROR` 走镜像）；源码构建只调用本地工具链；profile 追加按用户给的路径
  操作并备份 `.backups/`；系统探测调用 `nvidia-smi` 与 PowerShell 只读取数值。无遥测。
- **删除**：删除 `<userDataDir>` 即可；卸载插件不会删除启动器目录、`models-config.ini`、模型文件或启动器仓库。
