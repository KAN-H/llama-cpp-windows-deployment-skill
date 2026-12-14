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

---

## 中文摘要

shim 把推理请求转发给配置的上游（默认回环地址，可改为其它 HTTP(S) 服务）。请求体与凭据不主动落盘；
诊断仅在内存保留最多 200 条请求元数据（含路径与 User-Agent，查询串替换为脱敏标记），重启即清空。
上游凭据在 Router 模型列表响应中被打码。回环端口无客户端鉴权，不应视为安全边界。
