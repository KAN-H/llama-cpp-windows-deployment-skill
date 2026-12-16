# lib/ provenance

These modules are vendored verbatim from the author's working plugin
(`dsh-llamacpp/lib/*.js`, MIT) at the start of T02. They depend only on Node
builtins and each other, which is why they could be moved without edits: the
DSH coupling lived in `index.js` (tools/schema/lifecycle) and `web.js`
(`ctx.webServer` route registration), and both are replaced by this package's
`core/` plus its adapters.

`web.js` is deliberately **not** vendored. Its route table moved to
`core/routes/registry.js`; its transport/guard code became the adapters.

Rules while these live here:

- Behaviour must stay identical; changes carry their own test.
- Nothing here may import a DSH package. `check-workspace` fails on host
  absolute paths, and the package ships `lib/` as-is.
- `lib/capabilities.js` is a description table (menu/flag map), not executable
  argv. Only `lib/launcher.js` names what may be run.
