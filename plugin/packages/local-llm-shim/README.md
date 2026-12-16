# @kan-h/dsh-local-llm-shim

DSH plugin that exposes a stable `local-auto` model alias for a llama.cpp
router. It follows a loaded model, or a sleeping model that can be awakened
by the request. Explicit model requests follow the configured `stick`,
`strict`, or `adaptive` policy.

The default endpoint is `http://127.0.0.1:8090/v1`, with the router at
`http://127.0.0.1:8082/v1`. Configure the router credential in the DSH
credentials service or the environment variable named by `apiKeyEnv`; do not
put credentials in the upstream URL. The listener only accepts loopback
addresses and does not authenticate local clients. Do not start another shim
on the same port.

This package is under development. Isolated fake-router tests cover routing,
streaming and credential handling, but installation inside a clean DSH
environment and the suite package are not yet verified.

The implementation was adapted from the existing MIT-declared
`dsh-local-llm-shim` plugin. It does not depend on a sibling harness checkout.
