# Privacy

## What is stored

- Plugin logging is disabled by default. When `logPath` is configured, the log
  records action names, exit codes, elapsed times and model ids, with 2 MB
  rollover.
- The job store and metrics are prototypes or planned features, not connected
  to the application. Standalone startup does not create or recover `.jobs`.
- Launcher writes are disabled by default; `--allow-writes` explicitly
  enables parameter and update writes to the configured launcher directory.

## Credentials and prompts

The router key can come from configuration, the DSH credentials service or an
environment variable. It is sent in an authorization header. Known router keys
are removed from router results, and common secret formats are redacted from
other output; pattern-based redaction cannot guarantee removal of every secret
that might appear in external logs. Review output before sharing it.

The model "wake" action sends a single-character prompt with `max_tokens: 1`
and returns timing and token counts rather than the response text. The
upstream server may have its own logging policy.

## Network

The standalone UI listens on loopback. Router and shim endpoints default to
loopback, but can be configured to use other HTTP hosts. The installer is not
implemented yet.

## Removal

Delete any configured plugin log and its rollover file. Removing the bundle
does not remove the separate launcher repository it manages.
