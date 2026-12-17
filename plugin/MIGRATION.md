# Migrating to the plugin suite

English | [中文](./MIGRATION.zh.md)

The suite is additive: it reads the existing launcher directory, the existing
`models-config.ini`, Router and model files in place. Migrating does **not**
move models, rewrite launcher scripts or change the ports of a running
deployment.

## Before you start

- Back up the DSH profile file(s) you keep under source control or manually:
  `cordis.patch.yml` no longer has to be edited by hand for the suite, but if
  you previously added custom rows for an older `dsh-llamacpp` plugin, keep a
  copy before touching them.
- Note your `launcherRoot` (the directory that holds `llama-hub.bat` and
  `launcher/`), your model directory and the ports in use. The defaults match
  the skill's standard layout: router on `8082`, shim status on `8090`.
- Decide which switches you want. Both are **off** by default:
  `allowLaunch` (start/stop/switch, occupies VRAM) and `allowLauncherWrites`
  (parameter/update writes with backup). A read-only panel needs neither.

## 1. From a private/hand-written DSH plugin row

If your `cordis.patch.yml` already mounts an older custom llama.cpp plugin:

1. Stop DSH for that profile.
2. Remove or comment out the old row (the `- id:` block that pointed at the
   private plugin). Do not keep two rows with the same `id`.
3. Install the suite into the same profile:

   ```sh
   # from npm (published 0.1.0; predates the 2026-12-17 English server messages —
   # pack a source tarball for those):
   dsh plugin --profile web add @kan-h/dsh-llamacpp-suite
   # or from locally packed tarballs:
   dsh plugin --profile web add file:<release-dir>/kan-h-dsh-llamacpp-0.1.0.tgz
   dsh plugin --profile web add file:<release-dir>/kan-h-dsh-local-llm-shim-0.1.0.tgz
   ```

   `dsh plugin add` reconciles `dsh.profile.bundles` automatically; confirm
   with `dsh --profile web --dump-config` that the `llamacpp` row (and
   `local-llm-shim` if installed) appear once.
4. Configure the row in your profile's `cordis.patch.yml` (the bundle's own
   `cordis.patch.yml` shows every key): set `launcherRoot`, keep the default
   ports, and flip `allowLaunch` / `allowLauncherWrites` only when intended.
5. Start DSH again and open the "本地模型 / Local models" panel. The Overview
   view should show the same Router and models you had before. A first paint
   with missing pieces leads to the wizard; cancel it — you do not need the
   wizard on an existing deployment.

The shim plugin keeps the model id `local-auto`; if your private setup used a
different alias, point clients at `local-auto` or adjust the shim config
(`packages/local-llm-shim/cordis.patch.yml`). The shim's own port must be free
— do not start a second shim on the port a running private instance owns.

## 2. From the standalone skill (no DSH plugin yet)

Nothing to migrate on disk: the suite mounts the same launcher CLI and
`models-config.ini`. Three equivalent options:

- **Keep the skill only.** Copy `plugin/packages/llamacpp/skill/` (or the repo
  root payload) into your agent skills directory as
  `llama-cpp-windows-deployment`. No plugin or DSH required.
- **Add the standalone Web UI.** `node node_modules/@kan-h/dsh-llamacpp/bin/serve.mjs
  --root <launcherRoot> --allow-writes --allow-launch --data-dir <userDataDir>`
  without touching DSH.
- **Add the DSH panel.** Install the tarballs as above. The wizard's "DSH
  profile append" step can write the suite rows into `cordis.patch.yml` for
  you (dry-run first, `.backups/` copy, read-back verification and rollback on
  failure) — use it only when the profile has no conflicting row.

## 3. If you want the wizard to append the profile row

The wizard step (`POST /api/dsh-llamacpp/setup/profile-append`) appends under
`- insert:` and refuses to run if a conflicting row exists
(`profile_conflict`) or the file changed since the dry-run
(`profile_changed`). It backs up the previous file under `.backups/` and
verifies the result before reporting success. A failed verification restores
the backup (`profile_verify_failed` → 502). This is safe for a fresh profile;
for an existing custom profile prefer the manual edit in section 1.

## 4. Switching back / rollback

- **Profile rollback**: restore the `cordis.patch.yml` copy you made, or the
  latest file under `.backups/`; remove `@kan-h/dsh-llamacpp`,
  `@kan-h/dsh-local-llm-shim` and `@kan-h/dsh-llamacpp-suite` from the
  profile's `node_modules` / `package.json` (or start a new profile with
  `dsh --profile <new> ...`).
- **Writes rollback**: parameter writes and payload installs back up before
  overwriting. If a rebuild fails after a parameter write, the apply flow
  restores the launcher backup through `llama_hub.py --param-restore` with
  dual-hash verification (`--expected-sha` plus the backup hash); the backup
  stays in the launcher's backup folder if you need to restore it manually.
  The install record (`<userDataDir>/install-record.json`) records what was
  placed and its hash so you can tell existing files from installed ones.
- **Uninstall**: remove the plugin from the profile; delete `<userDataDir>`
  (`jobs/`, `metrics.jsonl`, `install-record.json`, `smoke.json`, `router.json`,
  `panel.log`) to drop plugin state. Model files, launcher directory and
  `models-config.ini` default to `<launcherRoot>` and are left untouched unless
  you delete them yourself.

## Compatibility notes

- The 19 legacy HTTP routes are unchanged; new routes are additive under
  `/api/dsh-llamacpp/...`. Existing tool names (`llamacpp_launch`,
  `llamacpp_router`, `llamacpp_params`, ...) are preserved; capability switches
  still gate them the same way.
- The suite never runs `llama_hub.py --write-docs` (it writes a plaintext API
  key into `launcher/docs/*.md`) and never prints API keys.
- Stopping a service requires a verified owner (process name, path, `--port`
  and the listening port); the suite never kills by name or port alone.
- Data directory default changed only in location (`<launcherRoot>/.llamacpp-panel`)
  for fresh installs; pass `--data-dir` / `userDataDir` to keep an old path.
