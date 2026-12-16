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

The security principal is the installed package and exact fingerprint, the
host-created page instance and top-level origin, the current account revision,
the conversation transport and its workspace. Declarations only give a page
permission to ask. The trusted host owns approval and revocation. Closing or
navigating the page, replacing the package or transport, and switching
conversations destroys the old page authority. A new page can get read-only
access without another prompt only for the same installed version, entry,
account route and workspace. Revocation, account changes, replacement and
Desktop restart clear those reusable grants. No paid or Agent write grant
is reused by a new request.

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
