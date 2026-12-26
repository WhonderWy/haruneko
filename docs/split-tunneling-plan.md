# Split tunneling — decision record

Status: **deferred / dropped** (Dec 2026). Do not implement from this file
without re-opening the design.

## What was asked

Per-request split for a single website: when a site is reachable both
through the proxy and directly, half of its requests should go via the
tunnel and half direct (effectively doubling the site's concurrent
limit); when only one route works, the site should be pinned to the
working route, annotated in the website details, with buttons to test
each route separately.

## Why it was dropped

Chromium's proxy configuration is **per-session and global**
(`fixed_servers` + `proxyBypassRules` / `bypassList`). Bypass rules are
host-level only: every request to a matching host goes direct, every
other request goes through the proxy. There is no per-request route
selection in the renderer `fetch` API, and toggling the global config
per request would race with concurrent downloads.

The only mechanisms that could deliver per-request splitting are:

1. **Dual sessions** (Electron `session.fromPartition` for direct
   fetches) — Electron-only, and `FetchConcealed` would have to move
   through main-process IPC with all header/cookie rewriting duplicated.
   NW.js has no equivalent session API for renderer `fetch`.
2. **A local relay** in the main process that Chromium connects to
   (`127.0.0.1:<port>`) and that forwards per connection to the upstream
   proxy or direct, round-robin per host. This is uniform across shells
   but is a genuinely new subsystem: HTTP `CONNECT` handling plus a
   hand-rolled SOCKS5 upstream client in Node.

Neither was worth building at the time. The host-level bypass list
previously sketched here does **not** satisfy the half/half requirement
and was dropped with the rest.

## What still works today

- Single upstream proxy (`socks5`/`http`/`https`) applied globally via
  `ProxyManager` → Electron `setProxy` / NW `chrome.proxy.settings`.
- Per-site concurrency (`WebsitePolicy.parallel`) and channel-scoped
  suspension (`DownloadPolicy.Blocked(id, channel)`), so a failing site
  or channel never blocks downloads for other sites.

## Revisit only if

A local-relay design is approved as a subsystem of its own (HTTP
`CONNECT` + SOCKS5 upstream forwarding, relay lifecycle, route table
persistence, per-site probing). Until then, no bypass list, no
`ProxyConfig.bypass`, and no route annotation should be added.
