# @kan-h/dsh-llamacpp

Local models panel for llama.cpp on Windows: router model management,
parameter tuning with a preview step, install guidance, and run metrics.

This package is both a DSH plugin and, through the same core, the backend of a
standalone Web UI that runs without DSH.

## Status

Work in progress. The core, both adapters and the job model are implemented and
tested; the installer and the bilingual UI are not finished. See
`../.dev-notes/2026-12-12-dsh-llamacpp-suite/` for the specification and the
ticket list.

## What it does

| Area | Behaviour |
| --- | --- |
| Status | Port probe, router `/health`, optional shim status, capability switches |
| Router | List, load, switch, unload and wake models without restarting the port |
| Parameters | Preview (never writes) → confirm → write → rebuild, with rollback on failure |
| Ops | Diagnose, audit, ini diff, draft audit, update preview and apply |
| Docs | Generated `models-config.ini` and the launcher docs, read-only |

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

The suite runs offline: no Python, no llama-server, no ports.

## Boundaries

- Never kills a process by name or port; stopping requires a verified owner
  (process name, executable path, `--port`, and the port actually listening).
- Never prints an API key. Router keys are read from the DSH credentials
  service or the environment and only ever travel in a request header.
- Does not run `--write-docs`: that path writes a plaintext API key into
  `launcher/docs/*.md`.
