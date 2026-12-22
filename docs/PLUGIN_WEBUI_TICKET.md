# Managed plugin WebUI

This source contract needs a client built with managed WebUI support and an
updated plugin package. A released minimum client version has not been assigned.
StepAudio 0.4.2 is the first consumer. Older clients can still run its MCP
and the standalone WebUI; they do not show the managed entry.

## Declaration and lifecycle

An independently distributed package may declare `webui` in `dfsc.plugin.json`:

```json
{
  "port": 8871,
  "path": "/",
  "guide": "docs/webui.md",
  "auth": "local-ticket-v1",
  "managedEntry": "dist/webui-server.mjs"
}
```

Desktop exposes the entry only for a verified recorded installation. `path`
defaults to `/`. `guide` is a package Markdown file; `managedEntry` names a
plain bundled `dist/<name>.mjs` file of at most 16 MiB. Opening or explicitly
starting the service runs that file with bundled Node, without a shell:
`--dfsc-managed --port <effective-port> --profile <private-dir>`.
There is no automatic startup, inherited account environment or Broker grant.
Like a native MCP, the child runs with the OS user's permissions, not in the
browser sandbox.

The plugin details list managed WebUI and packaged pages together under
Frontends. This does not change the manifest keys or privileges. Port and
service lifecycle controls belong to the managed WebUI entry.

Desktop sends `{type:"dfsc-webui-init",instance,fingerprint,key}` through the
private child IPC channel. `key` is 32 random bytes encoded in base64url and
is never logged or written to disk. Verify the recorded installation identity,
listen only on `127.0.0.1` at the supplied port, and respond
`{type:"dfsc-webui-ready",port}` or `{type:"dfsc-webui-port-in-use"}`.
Exit on parent disconnect. Do not detach or launch persistent subprocesses.

### Managed storage

Opt in with `"storage": "directories-v1"` inside `webui` (not `webui.host`).
Only then does `dfsc-webui-init` include `dataDirectory` and `cacheDirectory`.
On supporting clients the two directory fields are absolute, pre-created,
installation-scoped directories outside the installed package. The child can
store durable records in `dataDirectory` and rebuildable files in `cacheDirectory`.
Never send these paths to a page. They are distinct from MCP launch data,
the legacy `--profile` and browser storage. No old files are moved. Older
clients can reject a WebUI with this new manifest key. Require an updated
client before distributing an opted-in entry. No released minimum is assigned.
The host supplies directories, not a database or a sandbox. Use transactions
or file locking: a different-port restart can briefly have two writers.

Updates retain the installation identity. In plugin details under Permissions,
the owner can inspect file sizes and clear either directory after stopping the
service. Use regular files and directories only. Measurement stops at 20,000
entries including the root or 32 levels. Cleanup can still run on larger trees;
links and nesting beyond 128 levels block it. Uninstall retains storage unless the owner opts into removal
of managed data, cache and frontend preferences. Legacy profile, port and other
configuration are outside this cleanup. Reinstalling gets a new identity and
does not reclaim retained data. A cleanup warning after uninstall does not
mean the package should be uninstalled again.

Desktop verifies the HTTP listener before showing it. The page uses the existing
conversation-owned plugin inspector, with no browser tabs or address bar. A
user can pin it to the right rail; pinning alone never starts the service.
Stop affects only the owned process and closes its managed panels, not other
plugin pages or MCP connections. Hiding a panel retains it. Desktop exit stops it.
Updating requires stopping it first; uninstall can stop the target service in
the same confirmation and only proceeds once exit is verified. A different-port restart
verifies the new listener before stopping the old service. A same-port restart
must stop the old listener first. Desktop never terminates a port occupant
it did not start.

## Web session

1. The host sends JSON `{nonce,at,proof}` by POST to
   `/.well-known/dfsc-webui/issue` at the exact loopback origin. `nonce` is 32
   random base64url bytes and `at` is Unix milliseconds. `proof` is base64url
   HMAC-SHA256 using the decoded key over UTF-8 JSON of
   `["local-ticket-v1","issue",instance,port,nonce,at]`. Reject browser
   requests, old timestamps, reused nonces and stale installation receipts.
2. Return `{ticket,proof}` with `Content-Type: application/json; charset=utf-8`.
   The proof signs `["local-ticket-v1","issued",nonce,ticket]`. Make the
   random 32-byte base64url ticket single-use and expire it in 30 seconds.
3. Desktop opens the page with `#dfsc-ticket=<ticket>` in its own in-memory
   partition, restricted to the service origin. The page removes the fragment
   and redeems it in a same-origin JSON POST to
   `/.well-known/dfsc-webui/redeem`. Keep the resulting session origin-scoped;
   do not use cookies shared across loopback ports. Do not log tickets.

The view has no Desktop IPC, Agent handoff, permission requests or popups.
There is no handoff of managed panels to the system browser. Standalone command
line launch remains independent and can use its original login flow. The
listener proof verifies process ownership; it does not defend against native
code already running with the user's permissions.

## StepAudio independent settings

This is an integration for StepAudio, not a general WebUI settings API. The
recorded package opts in with `dist/webui-settings-v1.txt` containing
`stepaudio-settings-v1`; the host advertises it as `settings` at init.
`dfsc-webui-settings` with a numeric `id` reads a redacted settings snapshot.
A write adds `body` with current configuration `revision`, host `selection`,
changed `values` and optionally a replacement `apiKey`. The same-ID
`dfsc-webui-settings-result` contains `data` or a fixed `error` code.
The child must require a ticket session and exact origin for writes.
The host never returns a saved key and does not accept Broker settings,
account selection or an output-path edit from the WebUI. A destination or mode
change requires a replacement key when one is saved. Unchanged connection,
model, key and output path allow an active MCP to pick up new synthesis
defaults under the same routing selection. Connection changes require explicit
MCP reload and never switch a live MCP to a different account.
