# @kan-h/dsh-llamacpp-suite

This DSH bundle declares the panel and local-model shim as dependencies and
explicitly mounts both rows. The panel package also contains the standalone
skill payload.

Work in progress: installing or registering that skill, first-time setup,
and installation into a clean DSH profile are not implemented or verified
yet. The bundle is not a finished one-click installer.

The shim listens on loopback without authenticating clients. Its default port
must not be shared with another running shim; configure the row per profile
when necessary.
