# Plugin frontend capabilities

Both installed package pages and managed WebUI pages use the same versioned
frontend protocol. This is not the native MCP launch protocol, and existing
MCP grants and independent API settings do not carry over to frontend grants.

| Capability | Host boundary | Never implicit |
| --- | --- | --- |
| `account.voices` | Read only; return voice IDs, display names and an opaque per-plugin voice namespace | Cloning, writes, synthesis |
| `account.models` | Read only; return models and route support | Selection of a chat or billing model |
| `account.usage` | Read only; return supported allowance data | Probing by making a paid request |
| `model.text`, `model.asr`, `model.tts`, `model.image` | Explicit per-capability approval and selected account route | Independent key fallback, arbitrary endpoints |
| `agent.message`, `agent.task` | Explicitly submit bounded data to the bound conversation | Reading transcripts, invoking tools directly |
| `agent.files`, `agent.context` | Explicit host-mediated selection | Arbitrary filesystem paths or prior messages |
| `agent.frontend` | Authorize opening and updating the bound frontend | Dispatch to a different conversation |
| `agent.activity` | Observe new activity in one local conversation after confirmation | History, text, paths or tool arguments |
| `agent.follow` | Follow the selected local conversation across workspaces | Identifiers or inactive conversations |
| `agent.sessions` | Anonymous states of connected local conversations, including selection | History, titles or runtime identifiers |
| `frontend.channel` | Text and peer lifecycle between consenting static pages of the same installation | Other installations or OS messaging |
| `frontend.open` | Request another declared window of the same installation | URLs, sidebar, cross-plugin targets or automatic launch |

The security principal is the installed package and exact fingerprint, the
host-created page instance and top-level origin, the current account revision,
the conversation transport and its workspace. Declarations only give a page
permission to ask. The trusted host owns approval and revocation. Closing or
navigating the page, replacing the package or transport, and switching
conversations destroys session-bound page authority. A live page is not proof of a
user gesture. Agent writes always require separate confirmation.

## Window and activity candidate (2.0.0-preview.6)

Declare each permission separately in the calling entry's `host.permissions`.
From a user gesture, call `dfscHost.invoke(id, 'frontend.open', {entry: 'companion', surface: 'floating'})`.
The host confirms each request, verifies the installation and opens or finds the target.
Use `window` for an ordinary window. Floating windows require Windows.
The titlebar can also launch installed package windows directly without granting page permissions.

Register `dfscHost.subscribe(listener)` before `dfscHost.invoke(id, 'agent.activity', {})`.
After approval the result is `{ok:true,value:{subscribed:true}}`. Filter for the same
`id` and `status:'activity'`; `state` is `idle`, `thinking`, `working`, `waiting`,
`success` or `error`. The initial event contains only the current state, not history. Use `dfscHost.cancel(id)` to stop;
removing a listener alone does not cancel the subscription. Only one subscription
per page is allowed. Switching conversations, revocation or page teardown ends access.
No model account or microphone permission is required.

## Local window extensions (unreleased)

Minimum test host: a build containing these extensions (tested on the Windows
`2.0.0-preview.6` development tree, not every build with this version).
No public minimum release has been assigned. Both client and declaring plugin
must be updated. Older hosts may reject the manifest. No automatic launch.

All recorded third-party **static** entries may opt in. Managed WebUI cannot.
For example, add this entry to `frontends`:

```json
{
  "id": "monitor", "title": "Activity", "entry": "frontend/monitor.html",
  "surfaces": ["floating"], "floating": { "width": 160, "height": 112, "shaped": true },
  "host": { "version": 1, "permissions": ["agent.follow", "frontend.channel"] }
}
```

Floating entries allow only the three new capabilities, `frontend.open` and
single-session `agent.activity`. An entry declaring follow or sessions cannot
combine them with `agent.activity`. No storage, bindings, model, account, file
or conversation operations on floating or cross-session entries. A window
or floating entry declaring only local extensions and optionally `frontend.open`
is independent of the selected session and of the window that opened it.
Sidebars and mixed-scope workbenches remain bound. Hiding DFSC does not quit it.

Subscribe before invoking with a fresh UUID per call. All three extensions
take `{}`. Consent is via `invoke` or the plugin permissions panel, not
`requestPermission`. Once lasts for the connection; until quit and remembered
grants permit reconnection by that entry. Decisions are installation-, fingerprint-
and entry-specific, independent of model sharing. Package changes do not carry
these grants forward. Use the permissions panel to revoke one or all; closing
the page or cancelling the request disconnects it without erasing saved decisions.

```js
const host = await connectFrontendHost();
const stop = host.subscribe(event => {
  if (event.status === 'snapshot') render(event.snapshot);
});
const stream = host.begin('agent.follow');
render((await stream.result).snapshot);
// On teardown: await stream.cancel(); stop();
```

`agent.activity` now emits the initial six-state value after consent. Follow
and sessions return `{subscribed:true,snapshot}` and emit deduplicated
`{id,status:'snapshot',snapshot}` changes. One state stream per page.
Snapshots contain `{connected,state}`; drafts or unavailable selections
give `false` and `idle`. Sessions adds `sessions:[{key,active,state}]` with
opaque page-local keys. These are not handles for commands. Remote-owned,
scheduled and externally owned sessions are excluded.

Both peers call `host.begin('frontend.channel')` and await `.result` for
`{self,peers}`. Peers contain `{id,entry,surface}`; IDs expire on disconnect.
Use `await host.post(peer.id, text)` (raw bridge: `dfscHost.post`) for up to
4096 UTF-8 bytes, at most once per 50 ms per sender. The subscription emits
`joined`, `left` and `message` with a host-supplied `peer`; only `message`
includes `text`. Treat it as untrusted data, never as a command or HTML.
There is no offline queue, delivery acknowledgement or access to another window's DOM.
Cancellation, navigation, closure, revocation, replacement, uninstall and app
exit end the connection. Shutdown does not guarantee delivery of a final event.

## Model Services candidate (not released)

Minimum test host: the DFSC 1.0.5 **Model Services preview** with this extension;
the version number alone is insufficient. No public minimum release is assigned.
Users need a client update, plus an updated package for any new declaration or
SDK call. Old clients may reject extended declarations. Keep a compatible package
for old clients and check bridge methods before use.

Both frontend kinds can add `storage: ["plugin", "workspace", "account"]`
and/or `bindings: true` inside `host`. `permissions` remains required; it may
be empty for a storage-only or bindings-only entry. Use `connectFrontendHost`
from `examples/plugins/frontend-sdk/dfsc-frontend.mjs`:

```js
const host = await connectFrontendHost();
const previous = await host.storage.read('workspace');
await host.storage.write('workspace', previous.revision, { layout: 'compact' });
const current = await host.bindings.read();
// Only after the user asks to pause; the host confirms the change separately.
await host.bindings.request({ revision: current.revision, mode: 'paused' });
```

Storage is installation-scoped. `write` replaces one partition with a plain
object. A supporting client accepts nested objects and dense arrays of JSON
values (at most six container levels including the root, 128 entries per
container and 1,024 nodes including the root). Field names at every level
start with an ASCII letter and contain at most 64 letters, digits, dots,
underscores or hyphens. Credential-like names and values are rejected.
The existing limits remain (4,096 characters per string, 32 KiB per row,
128 rows and 512 KiB
per installation). Four pending operations and 24 requests/second per installation
are the limits. This is not a credential or authorization store. On `CONFLICT`
read again and reconcile edits; never blindly retry. `QUOTA` means reduce data.

```js
const saved = await host.storage.write('plugin', (await host.storage.read('plugin')).revision,
  { layout: { columns: ['title', 'date'], compact: true } });
// Only when the owner requests a reset of this one partition:
await host.storage.delete('plugin', saved.revision);
```

`delete` needs the declared scope and current revision, returns
empty data with a fresh revision and signals `storage-changed`. The empty row
still counts toward the partition limit to reject stale writers. It cannot select
another account, workspace or installation. The desktop owner can clear all
partitions in plugin details. Updating preserves them; a fresh installation
does not inherit them. Structured values and deletion require an updated SDK
and client (no released minimum assigned). Older clients reject these requests
with `INVALID_REQUEST`; after a downgrade they read only scalar fields and
replacing a partition there discards that partition's structured fields.

Subscribe to `storage-changed`, `bindings-changed`, `permissions-changed` and
`invalidated`. Re-read only the affected state. A binding proposal accepts
`revision`, `mode`, `models` and `independentCapabilities` as applicable, never
keys, tickets, paths or configuration fields. Independent settings must exist
before proposing them. `INCOMPLETE` requires inspection in the host.

`requestPermission(permission, model = '')` requests access without invoking
a model. The host can rate-limit requests (`BUSY`); do not ask on startup.
`context().permissions` reports read grants, not blanket paid access.
For `model.text`, use a shared `textChoices[].selector` from the resolved
context as `input.model`. In pool-aware clients (development, release minimum
not yet established), select by `pool` (`auxiliary` or `decision`) and
`selection` (`default` follows the pool default, `member` pins a member).
`fixed` pins a shared resource independently of membership. On older clients
without metadata, only `dfsc-auxiliary` is a known default. Never construct
selectors, substitute a direct resource for a removed member or infer an
entitlement from visibility. Jev is not a shared text model.

```js
const { textChoices = [] } = await host.context();
const choice = textChoices.find(c => c.pool === 'decision' && c.selection === 'default');
if (!choice) throw new Error('No shared decision text model');
const reply = await host.begin('model.text', {
  model: choice.selector, parameters: { messages: [{ role: 'user', content: promptText }] },
}).result;
```

This returns text, not a validated decision. Re-read the catalog after a
binding change. A removed member or changed default invalidates affected
requests; a different destination needs its own authorization.

The client may remember a read or model decision until quit or, only by
explicit choice, across restarts. It checks installation, fingerprint, entry,
workspace, caller, capability, actual account, endpoint, channel, region and
model. A fresh installation or unverifiable update cannot reuse an old grant.
Agent/MCP, background automation and frontend requests are distinct. Background
work cannot prompt. Revocation cancels local work, not charges already incurred.
User budgets are shared per installation and UTC day. Counts, reserved output
tokens, measurable PCM WAV input seconds and synthesis characters are ceilings,
not invoices. Unknown price information does not support a monetary allowance.

Requests are bounded and replay checked before they can cross the host boundary.
Abort and revocation stop local delivery and pending work; neither guarantees
that an upstream provider did not already accept a billable request. There is no
automatic retry. A browser capability is not a sandbox for the managed
WebUI's native server, which still runs with the desktop user's OS permissions.

`model.image` is image understanding, not image generation. An unimplemented
provider operation must report its capability gap rather than return an empty
success or fall back to a different provider, account, region or billing route.

## Add a frontend

Use `dfsc.plugin.json` to opt an individual entry into v1. For a page bundled
under `frontend/`, declare the following in `frontends`. For a managed WebUI,
use the same `host` object inside `webui`, in addition to its existing
`local-ticket-v1` and `managedEntry` declaration.

```json
{
  "id": "workbench",
  "title": "Workbench",
  "entry": "frontend/index.html",
  "surfaces": ["sidebar"],
  "host": {
    "version": 1,
    "permissions": ["account.voices", "model.tts", "agent.frontend"]
  }
}
```

Bundle `examples/plugins/frontend-sdk/dfsc-frontend.mjs` into your own page
assets or serve it from the same origin. There is no external SDK fetch,
user-supplied account token, arbitrary route, or renderer-to-main API.

```js
import { connectFrontendHost } from './dfsc-frontend.mjs';

const host = await connectFrontendHost();
let request;
let current = true;
const discard = () => {
  current = false;
  clearPrivateState(); // Clear account cards, selected clones and playback URLs.
};
const stop = host.subscribe(event => {
  if (event.status === 'invalidated') discard();
  if (current && event.id === request?.id) renderProgress(event.status);
});
addEventListener('pagehide', () => { discard(); stop(); }, { once: true });
request = host.begin('account.voices');
try {
  const { voices, channel, region } = await request.result;
  if (current) renderAccountVoices(voices, { channel, region });
} catch (error) {
  if (current) renderUnavailable(error.code);
}
```

Show built-in resources immediately and keep them separate from scoped data.
`voiceScope` namespaces local display names and preferences by plugin and the
current account binding and route. It is not a credential, can change on a
fresh sign-in, and should never be sent back to a model provider.
Discard account data and locally created media URLs on invalidation or page
retirement. Use `request.cancel()` to stop a request. Treat `DENIED`,
`UNAVAILABLE`, `CANCELLED`, `STALE_CONTEXT`, `BUSY`, `TIMEOUT` and
`PROVIDER_FAILED` as distinct states; do not silently retry a billed operation.
The Host permissions menu in a bound sidebar or the native page context menu
resets an individual permission and closes the old data-bearing pages.

### Agent work

`agent.message` sends bounded prose, `agent.task` sends a title and simple
fields, and `agent.files` asks the host to pick files for the bound conversation.
`agent.context` returns only connection state and the workspace display name.
The page sees operation status and safe Agent phase markers, not the turn's
messages or tool arguments. An explicit Agent `desktop_plugin_frontend`
`respond` call can return text and small text files to the initiating page
after a separate confirmation. It cannot open other pages from a
frontend-initiated turn.

For an Agent-started flow, the same tool opens a declared sidebar entry with
`operation: "open"`, sends bounded field/status updates with `"update"`, or
waits for a terminal reply with `"request"`. A late SDK subscriber can read the
current instruction using `host.context()`. Reply with `agent.frontend`, its
instruction ID as `job`, and `status: "complete"`, `"cancel"`, or `"error"`.
Receipts can include text. Only `"complete"` may include an artifact or up
to two small `.txt`, `.md`, `.json` or `.csv` files as name/text pairs. No
local paths are accepted from the guest.

While an Agent waits for a reply, `model.tts` in WAV mode may return an
`artifact` handle along with the normal playback bytes. Pass that handle in
the completion request to offer the actual WAV back to the Agent. Only the
latest WAV from that page and job can be delivered, and the host writes the
file under its private profile only after approval. Agent receives a readable
file with the exact returned bytes; guest receives no filesystem path.
Abort, expiry, replacement and replay cannot reuse a handle. The cached file
is temporary and is cleared on a later Desktop startup; it is not an export
location for long-term storage.

## Migration and capability gaps

- A package without `host` remains on its existing frontend and plugin
  runtime paths. A managed page opened outside the host has no frontend bridge.
- Leave explicit independent API configuration available where the plugin
  already uses it. Make the selected source visible before sending a paid
  request. Independent API is an explicit user selection, never an automatic
  fallback on denial, an unsupported capability, or a provider error.
- The authenticated model catalog and host adapter catalog are separate.
  Presence in either is not a guarantee of account entitlement.
- Account voices use the selected route's read-only `/audio/voices`. A route
  without that operation returns `UNAVAILABLE`; the client can still show
  built-in voices. Account usage returns supported projected quota only.
- The v1 model adapters include text, TTS, ASR, and image understanding.
  Image generation, arbitrary tool invocation, video, and historical
  transcript access are not part of the frontend protocol.

## Reproduce Native Acceptance

Run from `Desktop/` with a staged runtime whose pin and patch hashes match
this checkout. Provide new, absolute output paths. Run tests in sequence so
they do not compete for the same loopback ports. Each Electron invocation
owns a disposable profile; no production account or provider is required.

```powershell
$env:DESKTOP_TEST_RUNTIME = '<matching staged runtime>'
$candidate = '<new candidate app directory>'
node scripts/build-plugin-center-verification.mjs $candidate
$env:DESKTOP_VERIFY_MAIN = $candidate
$env:DESKTOP_FRONTEND_PINNED_MARKET = '<market snapshot root>'
$env:DESKTOP_FRONTEND_CATALYST_PROTOTYPE = '<bundled Catalyst preview.2 prototype package>'
$env:DESKTOP_VERIFY_OUTPUT = '<new SDK evidence directory>'
node scripts/verify-plugin-frontend-capabilities.mjs --verify-wav-handoff --verify-replacement --verify-account-switch
```

Use a marketplace snapshot with StepAudio 0.4.2 (`26cc2a698c031ffa266d035e705bf368cf316f71`)
and Catalyst preview.1 (`613ac8aef9754b5cceaa566b8368ddc8058da8d2`); the driver
checks package fingerprints before installation. The StepAudio copy keeps
the actual page, built-in catalog, and managed service. The adapter routes its
voice and synthesis controls to the SDK and copies the same page into a
declared package entry. The Catalyst preview.2 prototype is not preview.1:
its adapter replaces an obsolete manifest field, accepts the current
`local-ticket-v1` init without the old settings IPC, and appends SDK controls
to the genuine setup page. It does not implement the old settings RPC.
`result.json` records original and adapted fingerprints, adaptation changes,
and completed assertions; the test never edits either plugin checkout.

For the unmodified StepAudio contrast, run the same command below twice,
setting `DESKTOP_VERIFY_MAIN` to the unchanged baseline and then the
candidate, and giving each its own `DESKTOP_VERIFY_OUTPUT`:

```powershell
$env:DESKTOP_STEPAUDIO_PACKAGE = Join-Path $env:DESKTOP_FRONTEND_PINNED_MARKET 'plugins/dfsc-stepaudio'
node scripts/verify-managed-stepaudio-webui.mjs --verify-legacy-cold-start
```

StepAudio 0.4.2 with empty independent configuration opens Settings and
does not show voice cards. This is not the newer voice-onboarding assertion.
The adapted SDK cold-start case separately checks that default and
account-scoped voices are both rendered without manual refresh.

For unmodified Catalyst preview.1, use its separately prepared runtime at
the pinned author commit. Disable the prototype option and choose another
new `DESKTOP_VERIFY_OUTPUT`:

```powershell
$env:DESKTOP_VERIFY_MAIN = $candidate
$env:DESKTOP_FRONTEND_CATALYST_PROTOTYPE = $null
$env:DESKTOP_FRONTEND_CATALYST_RUNTIME = '<built independent Catalyst runtime at 613ac8ae>'
$env:DESKTOP_VERIFY_OUTPUT = '<new published Catalyst evidence directory>'
node scripts/verify-plugin-frontend-capabilities.mjs
```

These tests use real installed page bytes and native Electron and Step Code
processes, with a loopback fixture model and a synthetic account/provider.
They do not establish entitlement, a live Step Plan voice-list response,
live synthesis charges, or Catalyst provider/media execution.
