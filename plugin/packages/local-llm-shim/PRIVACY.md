# Privacy

The shim sends inference requests to the configured upstream. The default
upstream and listener are loopback addresses, but the upstream can be
configured to use another HTTP(S) server.

Request bodies and credentials are not intentionally written to disk.
Diagnostics retain at most 200 request metadata entries in memory, including
paths and user agents; query values are replaced with a redaction marker.
The configured upstream credential is redacted from router model-list data.
Restarting the plugin clears its in-memory diagnostics.

The loopback endpoint has no client authentication. Other local applications
can access it; do not treat it as a security boundary.
