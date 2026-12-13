# Privacy

## What is stored

- Plugin log at `<pluginDir>/logs/llamacpp/plugin.log` (2 MB rollover) unless
  `logPath` points elsewhere. It records action names, exit codes, elapsed times
  and model ids.
- Job records and job logs under the configured user data directory:
  `<userDataDir>/jobs/<id>.json` and `<id>.log`. They contain the job input, its
  progress, the final result and the captured output.
- Run metrics, when collected, as JSONL: model id, parameter hash, build, host
  hardware, and measured throughput/VRAM.

## What is never stored

- API keys. A router key is read from the DSH credentials service or from an
  environment variable, placed in a request header, and never written to a log,
  a return value or a generated document.
- Chat content. The model "wake" action sends a single-character prompt with
  `max_tokens: 1` and records only elapsed time and token counts.
- Launcher file contents beyond the specific fields the panel displays.

## Network

Only `127.0.0.1` / `::1`. The panel never proxies to the internet. The
installer contacts GitHub releases only after an explicit confirmation, and the
URL is shown before the download starts.

## Removal

Delete the job directory and the plugin log. Removing the bundle removes the
plugin; the launcher repository it manages is a separate directory and is left
untouched.
