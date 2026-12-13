# Evidence

Screenshots and the animated reel are **not committed**: they show the
maintainer's own model names, preset ids and paths, and this repository is
public. Each run writes them outside the tree.

## Reproduce

```powershell
# 1. serve the panel against your own launcher root (read-only)
node packages/llamacpp/bin/serve.mjs --root <launcherRoot> --port 8099 --no-open

# 2. capture the eight views (needs playwright-core and a Chromium/Edge)
node ops/capture-evidence.mjs --url "http://127.0.0.1:8099/?token=<from step 1>" `
     --out <somewhere outside the repo> --playwright <path to playwright-core>

# 3. optional: one looping GIF
pip install --target <tmp> pillow
python ops/compose-gif.py --dir <out> --pillow-path <tmp>
```

## What the report proves

`report.json` is written next to the images and lists, per view, whether the
navigation button was found and how large the screenshot is (a blank page fails
the size floor). It also separates:

| Field | Meaning | Gates the run |
| --- | --- | --- |
| `views[].ok` | button found, image non-trivial | yes |
| `pageErrors` | uncaught exceptions | yes |
| `failedRequests` | HTTP >= 400, expected ones included | no (printed) |
| `consoleErrors` | browser console errors | no (printed) |

## Acceptance run, 2026-12-13

Standalone panel against a real launcher root, router stopped:

- 8/8 views captured
- `pageErrors: 0`, `failedRequests: 0`, `consoleErrors: 0`

Two real defects were found by this run and fixed:

1. `runReadAction` returned `json: true` but dropped the parsed `data`, so the
   model and parameter views showed "launcher returned no JSON" even though the
   CLI was fine.
2. `router-models` answered `404` when the router was offline; it now answers
   `200` with `ok:false`, matching the DSH routes and removing console noise.

## Not covered here

The DSH-side panel is not captured: doing so means installing the bundle into a
profile, which is the VM acceptance step (T19). The standalone shell exercises
the same bundle, so a broken panel would fail here first.
