# @kan-h/dsh-llamacpp

Local models panel for llama.cpp on Windows: router model management,
parameter tuning with a preview step, install guidance, and run metrics.

This package is both a DSH plugin and, through the same core, the backend of a
standalone Web UI that runs without DSH.

## Status

Work in progress; this is not yet a complete installer or a validated release.
The core and adapters have isolated tests, but the job prototype is not
connected to the UI or installer. The public skill's launcher also lacks some
commands expected by the panel. Bilingual UI, installation, metrics, and
clean-machine acceptance remain unfinished. See
`../../.dev-notes/2026-12-12-dsh-llamacpp-suite/` for the specification and
ticket list. When the launcher explicitly rejects a required structured
parameter option, the panel reports an incompatible launcher rather than a
generic JSON error; a full capability probe is still pending.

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
package. Background job execution and recovery are not yet enabled.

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
Apache-2.0 license. It remains usable as a standalone skill; automatic
installation or registration from this plugin is not implemented yet.
The panel package declares MIT, and its bundled React distribution includes
its MIT license under `clients/panel/vendor/`.

## Boundaries

- Never kills a process by name or port; stopping requires a verified owner
  (process name, executable path, `--port`, and the port actually listening).
- Never prints an API key. Router keys are read from the DSH credentials
  service or the environment and only ever travel in a request header.
- Does not run `--write-docs`: that path writes a plaintext API key into
  `launcher/docs/*.md`.
