# @kan-h/dsh-llamacpp-suite

This DSH bundle declares the panel and local-model shim as dependencies and
explicitly mounts both rows. The panel package also contains the standalone
skill payload and registers `llama-cpp-windows-deployment` as a bundled skill
when the host exposes the `skills` service.

Install after publishing (or from the packed tarballs):

```sh
dsh plugin --profile web add @kan-h/dsh-llamacpp-suite
node tools/pack-release.mjs --out dist/release   # creates the three tarballs
dsh plugin --profile web add file:<path>/kan-h-dsh-llamacpp-suite-0.1.1.tgz
```

The suite tarball's dependencies are versioned packages, so an offline
install of only the suite tarball needs those dependencies from a registry or
a local override; installing the packed `@kan-h/dsh-llamacpp` and
`@kan-h/dsh-local-llm-shim` tarballs directly works in an isolated
`DSH_HOME` (verified on the DSH 0.2.1-alpha.1 web profile).

The shim listens on loopback without authenticating clients. Its default port
must not be shared with another running shim; configure the row per profile
when necessary.
