# LAN Web Remote: Task Takeover

New browser pairings ask for one confirmation on Desktop and grant access to
the whole workbench, including independent chats and future projects. Browser
text sending and task takeover are included without changing chat permission
presets. Previous scoped grants retain their separate text and takeover settings
until the device is paired again. The phone keeps a fixed composer, a separate reading
position and an explicit return-to-latest action. Closing the tab does not stop a
task. Reopening does not replay any decision or stop.

The browser session drawer uses Desktop project disclosures, title highlighting
and theme tokens. Filtering only searches titles and project names already
visible to the device. Drafts, reading anchors and unresolved send receipts are
kept by session in tab memory. Returning reads the transcript again; reconnect
restores the last view only after the catalog confirms access. Explicit
disconnect or a return to pairing clears these states. Reloading the tab does
not restore them.

- Stops are for the visible native run only. Step Code compares and consumes a
  per-run token before calling abort. A stale token or a different session cannot
  stop its replacement. A queued/compacting/specialized run or an older runtime
  may require stopping in Desktop instead.
- Tool decisions, permission to ask, structured answers, Plan review and Plan
  feedback retain different native meanings. A Plan edit request does not
  approve the plan. Unrecognized or incomplete prompts stay in Desktop.
- Device-scoped opaque tokens bind the pending request and its exact revision.
  Desktop and the browser consume the same native request. A submitted decision
  is not evidence of a successful tool call or completed turn.
- A failed connection does not imply success or trigger an automatic retry.

## Workbench

The browser uses the Desktop Markdown and composer components. The desktop
layout docks the session directory and summary on opposite sides; narrow
screens open them as separate drawers. The transcript and its compact tool
groups scroll independently of the composer.

- A registered, writable project can open a draft from its `+` button. Only
  sending the first message starts a new Ask session. It does not replace the
  Desktop selection or its current draft. Existing cold sessions remain read-only.
- The summary uses the Desktop task rows, history, progress bar and diff renderer.
  Tasks reflect the selected running or resident session, without opening a cold
  worker. Changes are redacted excerpts from that turn's recorded edits, not
  a Git diff or access to arbitrary files. There is no revert action.
- Saved history is paged. The open session's live projection is polled for
  incremental replies without auto-scrolling someone reading older messages.
  Only an explicit receipt lookup follows an unconfirmed send.

## Local and Phone Acceptance

Build into an isolated output, then run `node scripts/preview-web-remote-takeover.mjs`
from `Desktop/` with `DESKTOP_WEB_REMOTE_DIST` pointed at its `dist/web-remote`.
The preview binds to loopback and renders production components with fixture
data. It neither contacts Step Code nor executes tools. Reset from the directory
to replay the examples.

| Local check | What it covers |
| --- | --- |
| `node scripts/verify-web-remote.mjs` | Chromium light/dark desktop and narrow screens, keyboard-height simulation, pane focus, diff scrolling, first-send receipt recovery with no replay, and approval/question/Plan/stop UI against fixtures. |
| `node scripts/verify-web-remote-electron.mjs` | Isolated Windows Electron with verified loopback HTTPS and the staged runtime. One-click workspace pairing, legacy scoped history, independent chat history, first and subsequent sends to a local synthetic model, live replies, summary routes, exact stop, revocation and relaunch. Set `DESKTOP_WEB_REMOTE_HOST` to the isolated Desktop output and `DESKTOP_WEB_REMOTE_HOST_BUILD=1`. |
| `pnpm exec tsx --test tests/web-remote*.test.ts` | Scoped protocol, ownership and revocation races, bounded projections and receipt semantics. The native question/stop test requires the staged patched runtime; point `DESKTOP_WEB_TEST_NODE` and `DESKTOP_WEB_TEST_STEP` at that runtime when it is not under `Desktop/runtime`. |

The local checks do not establish physical LAN reachability, browser certificate
trust, real-provider behavior or packaged-app readiness. Follow the
[Via device checklist](LAN_WEB_REMOTE_PHONE_ACCEPTANCE.md) for the full phone run.
