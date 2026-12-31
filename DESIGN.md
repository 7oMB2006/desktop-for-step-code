# Design System

## Plugin Reload

Recorded installed MCP plugins expose an icon-only reload action on the catalog
card and detail header, independent of the selected conversation. The first
click starts without confirmation. Clicking again while running opens the same
operation; the card's ring also opens details after the operation finishes.
Details use a native dialog with focus return and a collapsed instance list.
The card grid stays put, and waiting and failures never open the dialog by
themselves. Completion gives a brief success or failure toast. The ring
counts failures explicitly and does not carry results to a replacement package.
Keep keyboard focus on the trigger while starting the operation.

The ring distinguishes ready, occupied (hatched), unknown (dim), loading,
loaded, failed and cancelled targets. The count says ready before execution
and loaded once execution begins. Stable segments animate between states and
close their gaps on full success. Respect reduced-motion preferences.

Reload changes only existing eligible connections of the target MCP plugin.
An in-flight call or a pending approval for that plugin delays its instance,
while other instances can proceed. Unrelated tools and conversation processes
remain running.
Waiting can be cancelled; started replacements finish. Unsupported ownership,
hosted authorization and service-topology changes do not fall back to
restarting the session. Closing details does not cancel pending work, which
is tied to the package/configuration, runtime generation and session identity.
Do not wake disconnected sessions or show a chat/composer banner.
Inspect target membership before displaying ownership. Confirmed Remote and
external-task owners are skipped, not queued. Use the existing dialog and
session navigation, with the appropriate next step and an explicit retry.

## Plugin Update And Removal

Update and uninstall share host-owned preflight and a secondary confirmation
listing affected sessions. Idle owners can be explicitly released and restored
after the mutation; busy or unknown sessions offer direct navigation, never a
force-stop action. Uninstall remains destructive even without runtime owners and
always requires confirmation. Keep conversation history, unrelated MCP settings
and production profiles outside removal scope. A failed release blocks deletion;
an uncertain result offers review instead of an automatic retry.
If the target has a running managed frontend, show shutdown in that same
confirmation. Verify the target service stopped before uninstalling. When the
package is proven intact after a failed removal, show the stopped service and
offer a fresh removal check without restarting it.
New catalog issues open the inline Plugin Messages popover without taking focus.
Dismiss automatic openings five seconds after the latest issue; leave manual
openings and previously shown messages available without replaying on navigation.
Reopening a committed update result can show a failed restoration as
reconnected once the host observes the same conversation fully usable. This
does not replay the update or rewrite its journal. Unresolved remote forwarding
and other failures remain visible; a historical recovery result does not open
itself over the catalog.
An idle affected Remote session can pause forwarding during confirmed maintenance.
Name the pause in the confirmation action. Preserve the channel authorization and
show forwarding recovery separately from package and session recovery. When
forwarding cannot resume, open the corresponding session in Remote Access rather
than asking the user to unbind or repeat the plugin operation.
Update blockers list affected sessions without a disclosure. Viewing saved
details does not start another update. A configuration mismatch is separate
from ownership, and explicit configuration setup changes are disclosed before
applying. Installed card footers wrap the action group when space runs out;
visible service state remains on one line. While an update is pending, omit
the on/off text already conveyed by the service switch. Keep the switch,
partial service state, and runtime warnings visible.

## Plugin Risk Confirmation

Plugin-declared risks use a host-owned native warning dialog before a supported
authorization action. Cancel is the default and escape action; remember is
unchecked. Display plugin identity and host-derived scope separately from
plugin-authored prose. Acknowledgement grants no permissions. Never gate stop,
revoke or unrelated work behind a risk prompt. Connection associations are
explicit selects, not inferred names; preserve four-pixel form focus gutters.

Text tabs use the titlebar's compact rounded hit target with horizontal padding
and themed hover and keyboard focus. Keep the selection underline separate from
the hover surface; browser and terminal close buttons remain separate targets.
Compact inspectors can reduce horizontal padding without removing the focus ring.

## Right-Rail File Preview

Keep a single file in the existing compact identity row. Show the shared text
tabs when more than one file is open. Reopening a file selects its existing tab;
same-name tabs display the shortest distinguishing folder suffix. Arrow keys,
Home and End select tabs, and Delete closes the focused tab. Closing the active
tab selects its next neighbor, otherwise the previous one. Closing the last
returns focus to the chooser. Retain metadata and reading state per tab, but load
only the selected file's content. A different conversation or project starts
with an empty preview context; no tabs or text scale persist across restarts.

An open File Preview accepts trusted native, local regular file drops in either
the empty or occupied state. Highlight only during a file drag and report
skipped files in the panel. Drops are read-only, do not route to the browser or
composer, and do not launch file associations. The existing chooser and chat
and delivery links retain their opening policies. At most 16 tabs are open per
context. Preview text, including SVG source, CSV/TSV cells and DOCX text, can be
scaled from 80% to 200% without changing the chat typography. The toolbar's
percentage resets to 100%. Ctrl on Windows or Cmd on macOS plus `+`, `=`, `-`,
or `0` applies only while the text preview owns focus. On Windows, Ctrl+wheel
over the plain text/code, Markdown (rendered or source), or DOCX reading area
uses the same steps without moving focus or scrolling the preview. Unmodified
wheel scrolling is unchanged. PDF and image sizes are controlled by their
existing preview modes.

## Desktop Hooks

Settings > Hooks lists project-scoped event handlers and required protections,
trusted local scripts, action resources and metadata-only activity. An
unavailable required protection remains visible and retains an explicit disable
action. Declarative rules and project import remain separate. Plugin Center
shows a handler's event, origins, extra fields, amendments and actions before
project authorization. A required protection is opt-in for before-execution
handlers; upgrading does not silently remove it. Action bindings select an
existing resource of the correct type in the selected project.
Local script review shows the selected file, interpreter, digest and exact
arguments, and states that the script runs with the user's permissions outside
a sandbox. Commands and HTTP destinations use host-owned selection and native
confirmation, with cancel as the default. The plugin workspace presents
authorized structured output as text without executing a plugin frontend or
showing results from another project. Reuse native form controls, the shared
disclosure motion and chevron, the four-pixel focus gutter and reduced motion.

## Information Hierarchy and Configuration

Design settings around the decisions people make, not the order of fields in
the configuration object. Before building a complex panel, identify what a
first-time user needs to choose, what a returning user needs to scan, and
what needs attention when something goes wrong.

### First Use and Daily Management

- Start an empty view with the first meaningful choice. Once items exist,
  lead with their identities, current states and pending decisions. Keep Add
  available without leaving a blank creation form below the list.
- For dependent choices, ask about intent before implementation details.
  Name presets by outcome and explain what each permits. Keep simple edits
  inline; do not turn independent settings into a wizard.
- Put infrequent overrides behind a shared animated disclosure. Summarize
  effective choices when collapsed. Keep invalid or blocked settings
  discoverable and give a direct route to the field that needs attention.
- Going back to review a choice preserves the draft. When a change invalidates
  earlier choices, make the reset apparent. Never carry broader permissions
  silently into a narrower preset.

### Reading Order

- Use spacing to group related fields, subtle dividers between peer sections,
  and indentation to show ownership. A quiet vertical guide can connect a long
  expanded section to its parent. Align sibling headings and align their
  fields one level inward. Avoid a divider per field or a box per level.
- Give the item's identity and actual values more visual weight than labels,
  identifiers and explanatory text. Use familiar icons as scanning cues, not
  as a substitute for ambiguous labels. Keep identifiers and paths readable
  and selectable when they distinguish otherwise similar items.
- Keep state next to the item it describes, visible even when collapsed.
  Pair a short text label with a semantic color and a dot or icon. Distinguish
  configured from connected, and unknown from failed. Never rely on color alone.
- Use aligned label/value pairs for independent facts rather than a sentence
  of dot-separated flags. Collapse columns and reduce indentation in narrow
  panes before truncating meaningful values or clipping focus rings.

### Help and Decisions

Use a small, separately focusable Info button beside a label for optional
definitions, examples or protocol details. Reuse the shared `AppTooltip` on
hover and keyboard focus. Give the button an accessible name and expose the
explanation to assistive technology. Opening help must not toggle its setting
or expand its section.

Keep decision-critical information visible at the point of action. For
example, a tooltip can explain how an independent approver works; the rule
that the dispatching agent must not hold signing authority belongs beside
the approval control. An authorization review shows the actual targets,
permissions and consequences, not just the preset name.

Use [Worker connections](Desktop/src/WorkerPanel.tsx) as a reference. Check
the empty view, several items, pending work and adjacent expanded sections
in light and dark themes, at narrow widths and with keyboard navigation.
Without hovering, can someone tell what is active, which item owns each
control, and what approving the next action will change?

## Form Focus Visibility

The #262 softened focus ring is the default for ordinary form fields across
the app, not a search-only style or an opt-in for a few settings pages. It
covers text, search, URL, password, number and other editable inputs, textareas,
native selects and field-shaped custom selectors. This includes provider/model
configuration, global instructions, typography, session migration, rename and
edit dialogs, and fields added in future sections.
Their focused/active indicator must remain fully visible on all four sides,
including rounded corners. Scroll, overflow and animated-disclosure containers
must reserve enough internal space for the complete outline, offset and shadow;
the current form treatment requires at least a 4px gutter. Keep focused controls
clear of scroll edges with scroll padding and scroll margins. Do not remove or
weaken focus indicators to conceal clipping, or change layout when focus moves.
Verify mouse and keyboard focus, the first/last field, multiline fields and
scrolled/resized forms in light/dark and narrow layouts. Acceptance must check
the focus extent against clipping ancestors, not just the input's border box.

The shared conversation input treatment uses a softened 1px focus outline with a
2px offset in the main conversation, MiniChat, BTW, background-agent follow-ups
and inline message editing.
Its color fades in over 240ms and out over 180ms without changing geometry.
Reduced motion switches the outline immediately, and forced colors use an
immediate 2px system highlight. The
[shared form styles](Desktop/src/form-focus.css) cover standard fields by
default. Field-shaped custom selector buttons use `form-focus-trigger`. Draw a
single ring on the element that owns the field border. Only input focus lights
a composite search shell; its clear button keeps keyboard focus without
lighting the shell. Do not add a second accent border or shadow.
Stellar and other themes supply colors and materials, not a different focus
width, strength or animation. Keep focus visible during autofocus, scrolling
and sidebar search disclosure. Toggles, radios, sliders, ordinary action buttons
and file-drop feedback retain their dedicated indicators.

## Attention Highlight

Use `AttentionHighlight` when progress requires a user decision or an attempted
action is blocked by an unresolved choice. Highlight the review entry or the
question, never the destructive answer. Do not use it for ordinary Save buttons,
recommendations, promotions, errors, loading, or ongoing work.

Wrap one element that forwards `className`. The default `surface` keeps text
steady (Skills review and provider confirmations). Use `content` for compact
approval, question and plan controls with an icon and label. Preserve the
control's semantics, keyboard focus, hit area and position.

Enter in 180 ms, sweep the theme accent every 4.8 s and breathe the background
and inset border every 3.4 s. Reduced motion keeps a static accent. Disabled
controls do not pulse. Clear the highlight when the decision is resolved or
cancelled. Routine renders must not restart it. A repeated blocked attempt may
replay the message only, without changing the pending target or remounting
buttons. In provider settings, keep Cancel and Discard beside the highlighted
message in the fixed footer, with Test connection and Save still available on
the right. Wrap action groups only when space runs out.

## Page Loading

The shared [PageLoadingState](Desktop/src/PageLoadingState.tsx) is opt-in, not
the default for loading or navigation. Use it only when a main view or bounded
content pane has no usable content yet and its initial load is observably slow
under representative conditions. Usage Overview's initial scan of local
history is the reference case. Verify the wait before reusing this pattern;
an async request, lazy import, or existing use elsewhere is not justification.

Render fast loads as soon as they are ready. Keep established session-history
placeholders and local button or toolbar feedback where they already apply.
While refreshing usable content, keep it visible and report progress in place.
Never delay ready content just to show or finish a loading animation.

When the pattern applies, center the 30px execution `MatrixPulse` above one
static, localized status line in the theme's muted text color. Keep one loader
across consecutive wait stages, such as a data read followed by a lazy view
import. The shared 120ms reveal delay and 160ms fade-in prevent flashing;
120ms is not a threshold for adopting the pattern. Once the result
or error view is mounted, crossfade the outgoing loader and incoming content
over 400ms using the same `cubic-bezier(.3333, 0, .6667, 1)` curve. Overlap the
two layers without shifting layout or blocking controls; never fade the loader
to blank before starting the content fade.

Expose one accessible status while waiting and remove it from the accessibility
tree as it exits. Reduced motion shows the static loader and then the result
immediately. Mount `PageLoadingState` in a bounded pane, pass a localized
`message`, and set `pending` only while no usable content is available. Pass the
result or error view as children; the shared component also waits for lazy
children to commit. Keep background refresh state inside the content view.
[Usage Overview](Desktop/src/UsageOverviewPanel.tsx) is the reference integration.

## Drag And Drop

Keep the dragged item visually tied to its source and give immediate feedback
about the destination. Use a dedicated grip when the row already contains
controls. Starting, dropping or cancelling a drag must not activate the row or
its controls. Provide a keyboard alternative and keep focus on the same item
after reordering.

For a flat priority list, reuse the [web search sorting motion](Desktop/src/priority-order-motion.ts).
The lifted row tracks the pointer without easing; displaced rows slide aside
using transforms and a 220ms cubic ease-out (`cubic-bezier(.22, 1, .36, 1)`).
Resolve the destination against the original row positions so moving rows
cannot shift their own hit targets. On release, settle from the current visual
positions into the new order. Keyboard moves use the same settling motion.
Reduced motion keeps direct pointer tracking and moves other rows instantly.

Dragging only previews the order. A valid drop commits it once. Escape, pointer
cancellation and release outside the list restore the saved order without a
write. If saving fails, restore the authoritative order and report the failure.
This pattern does not replace dedicated interactions for grouped sidebar moves,
file drops, resizing or panning.

## Error Banners

Reuse [`ConversationErrorBanner`](Desktop/src/main.tsx) for failures in the main
conversation view that need attention or a recovery action. Its layout and
motion are defined by `.app-error-banner` in [layout.css](Desktop/src/layout.css).
If another host needs this pattern, extract the existing component rather than
copying its markup or styles. Keep field errors beside their fields, modal
errors in their modal, and brief success or informational feedback in
[`NoticeToast`](Desktop/src/NoticeToast.tsx).

Center the banner below the window bar in the main view, not across the whole
window. Use a neutral surface, a semantic leading icon and an accessible
dismiss button with a fixed position. Lead with the failure, put a file or
directory path on its own selectable line and only show recovery actions that
apply. At narrow widths, wrap the body and actions without crowding the dismiss
target or clipping focus indicators. Reserve space above inspector headers
without moving the right tool rail. Use the shared short cubic entrance, with
no animation under reduced motion. Error banners do not auto-dismiss.

The caller owns the failure and dismissal state. Scope the banner to the
operation or conversation that produced it; a refresh or switch to an unrelated
view must not replay it. For a missing project directory, offer Locate folder
and Remove project only for remembered projects. A directory that blocks
startup remains recoverable on the initial main view, but ordinary snapshots
must not reopen the dismissed banner. An explicit retry can surface a new
failure.

## Desktop Workbenches

Sites, Usage, Schedules, the plugin catalog and Remote access use
`Desktop/src/WorkbenchHeading.tsx` and `workbench.css`. Use a single heading
inside `workbench-surface`, not a separate return strip. Pass the actual back
destination and localized label, a 20px feature icon or detail breadcrumb,
one h1 and optional `workbench-count`. Detail headings can receive focus.
Keep filters or a `workbench-segmented` tablist beside the title and put
commands in `workbench-actions`. Preserve each view's keyboard and focus logic.

Align the heading and body with `workbench-column` (1140px maximum, shared
container gutters). Reflow filters below the title at 710px and stack actions
at 380px based on available panel width, not window width. Scroll long content
independently using `workbench-scroll-frame`, `workbench-scroll` and `ScrollThumb`.
The shared shell owns the theme background (`--bg`), heading and gutters.
Do not override it with page-specific wallpaper or transparency. Body layout
is feature-specific: Remote access keeps channel cards, while dense lists
can use `workbench-list` and `workbench-item-mark`. Keep status and platform
restrictions next to the item they describe.
Check wide and narrow layouts in both languages and themes.

## Existing Components

Use the trackless `ScrollThumb` from `Desktop/src/ConversationScrollThumb.tsx`
as the default vertical scrollbar for Desktop-owned UI. Use its `compact`
variant for short lists and popovers, as in the composer quote preview and the
session label menu. Keep native wheel, touch and keyboard scrolling on the
content, hide its native scrollbar when using the shared thumb, and leave room
for the thumb and its focus indicator without covering content. The thumb
appears only when content overflows. Keep native scrolling controls where a
surface is owned by the OS or an embedded component.

For ordinary vertical lists use `TracklessScroll`, which observes the full
content wrapper and reserves a 14px hit area for the 4px thumb. Keep the
scrollbar outside the listbox or radio group. The keyboard focus ring follows
the thumb, not the full height of its hit area. For horizontal or mixed-axis
content use the transparent native fallback in `layout.css`. Do not set
`scrollbar-width: thin` or a non-auto `scrollbar-color` on these surfaces:
Chromium can then ignore the trackless pseudo-elements. Check both axes,
empty and filtered lists, keyboard focus and dragging in a narrow window.

MiniChat is a native view of a normal conversation, not BTW or a second agent.
Reuse the actual conversation/composer/queue/approval components and shared
tokens; omit unrelated rails and the performance footer. The titlebar entry
sits immediately before Minimize. A draggable compact header provides the
shared session menu, pin, Return, Minimize and Close. Minimize uses the native
window action, affects only MiniChat and preserves its session, draft and reading
state while work continues. Restore it from the taskbar/Dock or MiniChat entry.
Close hides without affecting work;
reopen resumes the mini selection, and Return explicitly transfers it to main.
Draft text, quotes/annotations and attachments are session-owned. Presentation
state is per window/session; streaming must not pull an older reader to the
tail. Use the shared return-to-bottom action, message anchors and stable
disclosure identities. Keep real approvals and failure/stop states intact.
Settings and larger tools return to main rather than fitting parallel control
surfaces into the mini window. Reserve the complete four-pixel composer focus
gutter in narrow and low-height layouts.
MiniChat's scroll handle and turn ruler follow the full-width transcript's right
edge, not the main window's centered reading column. Their height stays within
the transcript, with a separate text gutter. The session switcher is content-sized
and bounded; unused header space remains a native window-drag region.
Its anchored native popover groups conversations by project with independent
search/disclosure state, shared session/pinned-project ordering and a separate
independent-session group. Open the current project first; other projects start
collapsed with counts. Search temporarily expands matching groups, and same-name
projects show full paths. Per-project Plus targets that exact workspace without
changing main selection, sidebar disclosures or preferences. Retargeting an
unsubmitted draft follows the existing shared draft contract and keeps its input
and options. Reuse animated disclosures, the downward chevron, composite-field
focus gutters, keyboard/IME handling and reduced-motion behavior.

Shared text tooltips use a non-focusing manual native popover so they remain
above native menus and session pickers, without intercepting input or dismissing
their owner. Preserve the existing appearance and viewport gutter; measure
intrinsic width independently of the previous tooltip position. Keyboard focus
waits for its automatic scroll before placement. Closing the owning surface or
removing its trigger also removes the tooltip.

Settings > General > Sessions keeps sidebar ordering beside the default-on
automatic title switch. The shared tooltip on its help icon discloses the
extra request, possible model quota use and where the text is sent on hover
and keyboard focus. A shared model select below the switch defaults to Automatic
and groups manual text-model choices by configured provider. The choice saves
independently of the chat model and is retained while automatic naming is off.
An unavailable manual choice is shown as such and never falls back to Automatic.
In Automatic, an active Step Plan account sends the title request to its
own regional Plan endpoint independently of the chat provider. An Open Platform
account only generates titles for supported official Step chats. A manual
choice sends the excerpt only to that exact configured provider and model. New sessions
keep the first-message title when no eligible route succeeds. The request sends
only bounded first-message text, never tools or attachments; no fallback
request, retry, or transcript row. Manual names take precedence.
When a generated title replaces a visible temporary title, only the text
crossfades with a short cubic ease in the title bar and ordinary sidebar rows.
Manual renames, navigation, restored titles and reduced motion update instantly.

Context maintenance belongs in Settings > General, not its own category or the
Context inspector. The main percentage is global; the shared animated advanced
disclosure contains a global token ceiling and provider-qualified per-model ratio
overrides. Reuse theme focus treatment, the downward disclosure chevron and
reduced-motion behavior. The configured ratio is not a promise of the actual
trigger threshold: the model window, reply headroom, token ceiling, explicit
reserves and trusted project overrides may trigger earlier. Auto-save commits
completed edits, retains keyboard focus and reports read/save/conflict failures.
Reset touches only these thresholds, not CLM, automatic-maintenance enablement,
permissions or credentials. Legacy policy changes require explicit confirmation.
Saved values apply when a session runtime next starts; existing or reused
workers are not reloaded or restarted automatically.

Expanded slash templates retain a versioned runtime record of the original input.
Transcript rendering, copy/edit text and navigation previews use that record;
the model and canonical history retain the expanded content. Never infer command
provenance from English template wording or rewrite unmarked historical messages.

Summary MCP switches edit the same persistent per-server configuration as Settings.
Live connection counts remain runtime-owned. Saved changes show Restart pending
until an explicit session restart applies them; cancellation keeps them pending.
Running work and scheduled
hosts keep their existing restart guards. Switches have no tooltip, retain their
compact footprint and expose a larger invisible hit target.

If background shell commands are the only blocker to a manual runtime restart,
show a localized native warning with Cancel as the default and Escape action.
Name which work stops, what is preserved and any temporary Remote pause. Confirm
only for the same session and worker; recheck state before replacing it. Unknown
state never offers a force option. Plugin update, removal and idle recycling
never inherit this confirmation. Plugin maintenance distinguishes a running
background command from an active conversation turn in the affected-session list.

Runtime tool startup never reserves a transcript banner or auto-opens details.
Only failures or unconfirmed cleanup mark the existing sidebar Plugins entry
with a static dot, without changing its size or accessible name. Connecting and
healthy states never add chat controls. The plugin catalog contains current-session
tool status, settings and explicit guarded reconnect as an unframed section.
This section defaults to a single collapsed summary; its existing disclosure
chevron reveals service rows and actions in place. Hidden actions are inert,
and motion uses the shared disclosure animation with reduced-motion support.
Resolution removes the dot. A settled optional MCP failure is a local degradation,
not a confirmation gate for sending, queuing or steering. Keep identity, model,
pending startup and unconfirmed-cleanup guards. Stop remains independent.
An explicit first send from a new draft keeps the draft visible and shows
preparation in the centered composer context row, using the live-diff chip
appearance and fade. Send becomes Cancel until submission. Editing the
draft or leaving the conversation disarms the send.

Plugin browsing stays available during running tasks. Verified new installations,
service switches and generic configuration saves do not revoke live host leases.
New services and changed settings require a service restart, without forcing one
during the running task. Keep current-session restart
guarded. Host authorization changes and occupied package replacement
still require their specific safe-application checks; editable drafts remain usable.

Plugins use a main-view catalog and a separate detail level, not a split sidebar
or a small settings modal. Installed, Discover and Marketplaces share existing
theme tokens and cubic/reduced-motion disclosure behavior. The catalog shares
the solid Workbench surface, centered column, header and scrolling used by
Sites, Usage and Scheduled Tasks. Catalog tabs sit beside the title as a
segmented control. The trailing messages button reveals catalog-level notices
and errors in place without moving the grid; keep plugin-specific requirements
on their cards and configuration errors in their forms. Installed cards use at
most two columns and fall back to one based on available content width. Installed
cards keep category tags beside the version and place repository stars above the
footer, separately from installation provenance. Expose guide, verified GitHub
and guarded uninstall as icon actions on wide cards and move them into the same
overflow menu on narrow cards. The MCP service switch has no tooltip and does not
claim to unload skills or commands.
Details retain an accessible back action, sticky tabs, a shared trackless thumb
and a persistent save/restart footer. Main navigation preserves local plugin
configuration and conversation drafts; leaving a dirty plugin detail requires
confirmation. Saved keys are never loaded into renderer inputs. Generic
plugins may declare bounded settings with a verified native configuration consumer;
unsupported plugins retain raw MCP controls in technical Settings. Arbitrary
plugin code never executes in the Desktop renderer. Package Markdown and images are read on demand
through opaque references, never renderer filesystem access. Tutorials and
authorship remain author declarations; GitHub Stars are host-queried snapshots.

Recorded installations may expose authored pages and a managed WebUI in the same
Frontends detail tab. List entries with the destinations they declare and use host
controls to open, find or close the appropriate instances. A single entry with a
single supported destination may open directly from the detail header. Keep WebUI
process status, port, restart and stop under that entry without exposing them on
offline pages. Keep these controls separate from
the MCP switch. Installation never opens a page or chooses a destination on the
user's behalf. The author owns the page, not first-party navigation, agent
controls or credentials.

The sidebar destination follows its conversation and uses a dedicated inspector
with the shared header, width and close controls. It does not open a Browser tab
or include an address bar or history controls. Switching tools or hiding the
inspector leaves the page state intact; close from plugin details to end the
instance. A normal independent window is separately focusable. A Windows desktop
floating window is bounded, transparent and opens without taking focus.
Moving, pinning above other applications and custom hit regions are optional
properties of that window. Shape-enabled windows do not intercept clicks before
they have a valid input region. Transparency alone is not click-through.
Continuous movement should honor reduced motion.

Opening an existing instance reveals the same surface. Finding a moving desktop
window brings it within reach and briefly pauses host-applied moves. Host controls
can close it even if the authored page does not respond. Detached windows can
stay open while the main window is hidden, but not after application exit or
package replacement or removal. Make unsupported destinations and failed opens
explicit without opening another surface automatically.

Host-model plugins reuse this same detail form and save/restart footer. An
unconfigured installation has no selected source. Source selection is explicit,
not authorization. For opted-in consumers, the connected official account and
independent configuration can both be enabled; each capability has at most one
source. Unassigned rows do not inherit a source. For consumers that declare
independent tools, connection switches and model assignments are separate:
independent settings can stay enabled with zero direct model assignments, and an
official connection without assigned models carries no Broker lease. Turning off
one connection does not move its rows to the other. Older consumers retain their
single-source choices. Independent fields reuse the author's validated schema;
stored secrets never return to the renderer. The unframed
connection/authorization list is a query snapshot, not a balance or success
guarantee. Show actual session model, channel, region and per-capability approval
only when confirmed. Saving, failed saves, management changes and session/restart
changes invalidate the observation without discarding unsaved fields. The
existing active lease may show a highlighted authorization action for a
confirmed and available capability. It opens the host confirmation; it does not
invoke a provider, restart a session, or create or renew a lease. Retain the
first-call confirmation for users who skip the advance authorization.

Model connection settings share one three-source group. A plugin that only
uses its own model provider may explicitly declare the independent connection
in its settings schema. Show it as a fixed source, not a connection check,
and disable the two official sources. Source cards show only their label,
icon and selection mark; unavailable sources use the shared disabled style.
Keep no-model configuration forms unchanged.

Installed plugins may contribute one data-only desktop workspace with a
`main-view`, `side-panel` or `window` surface. All three render the same bounded,
host-owned Markdown pages; they are not arbitrary frontend execution points.
Their titlebar entry belongs to an independent plugin action group beside
MiniChat, never inside application menus or native window controls. The group
has its own component, DOM region, styles, focus and event handling, and reserves
no empty space when no valid installed contribution exists. Use fixed-size
icon buttons with accessible names and tooltips; narrow layouts must preserve
window controls and a usable drag region. Package raster icons have verified
light/dark variants with a host symbol fallback, not remote image requests.
Opening, tabbing and closing a workspace preserve conversation drafts and do not
submit prompts, grant permissions or claim a connected backend. Any configuration
action navigates to the existing plugin configuration flow. Missing or stale
packages clear the actionable workspace rather than displaying another package.
Main-view and side-panel shortcuts toggle their visible workspace; a window
shortcut opens or focuses its one native window. Opening a workspace transfers
keyboard focus into its selected tab, or restores its last visible focused
control when reopened. Returning restores the original entry, including the
overflow trigger. Main views use Back; side panels and native windows use an
explicit Close action with the correct accessible name.
This optional author contract requires a new host build, not a package-name
exception or an implied capability in all published 0.6.0 clients.

Agent Bridge workspaces keep their titlebar entry as a lightweight status
popover. The full connection page shows four preparation checkpoints: profile
marker, companion configuration, read-only identity/connection, and visible
authorized roots. Each checkpoint names its limited evidence, missing state and
next action. A found profile is not an installed or working Agent; valid
configuration is not a loaded companion; a successful read does not establish
dispatch readiness. Missing roots remain actionable even after connection
verification. Loading and failed checks clear old checkpoint evidence.
Profile selection belongs to its checkpoint, with forgetting beside the selected
path rather than a detached icon row. Setup, troubleshooting and first-task
actions only navigate explicitly declared package pages and preserve the
connection instance. No installer, pairing, authorization or task mutation is
implied, and task summaries never certify a successful first-run workflow.

For an `agent-bridge-v1` connection contribution, the titlebar shortcut instead
toggles a compact native status popover anchored below the same entry (or its
overflow trigger). It leaves the conversation and selected workspace untouched.
Show the verified identity, first-batch task summaries and observation time,
not an inferred live/idle Agent state. Reopen and explicit refresh read again;
no background polling or mutation belongs to this quick view. An explicit full
workspace action opens the main connection/setup view without toggling it closed.
Escape and explicit close restore the anchor; outside dismissal preserves the
clicked control's focus. Keep the panel bounded in short/narrow windows, preserve
complete focus gutters, and reject dismissed or stale-package results.

Plugin authoring, fixed layout and control/copy conventions
are documented in `docs/PLUGIN_AUTHORING.md`. `examples/plugins` separates a
native-installable resource starter from a host-owned React field template.
`examples/community/text-workbench` and `examples/community/desktop-companion`
demonstrate the separate packaged frontend contract.

Marketplace cards expose declared authors, DFSC version requirements and
required/optional external preparation. Unknown authors and requirements remain
explicitly undeclared; an absent dependency list is not a declaration of none.
Author bylines use the person icon and name without a visible label prefix;
retain a localized accessible author label. Version badges show the DFSC range
quietly when it matches; only warnings and unknown results need visible verdict
text. The complete version verdict and its limited scope remain accessible.
Version and dependency chips share one compact size, padding and quiet fill.
Keep version content continuous, without internal dividers or code-block styling.
A warning tints the whole version chip and uses one leading status icon plus
visible verdict text, never multiple separately framed segments.
External-preparation summaries are separate icon-and-count buttons, never
nested inside the card's guide button. They open an anchored native popover
without resizing the card. Mixed required/optional totals use a neutral summary,
not a claim that every item is mandatory. Empty and undeclared remain distinct
and can open their explanation. Escape, explicit close and a second click return
to the trigger; outside interaction, leaving the surface and catalog scrolling
dismiss the popover. Preserve visible keyboard focus, viewport bounds and reduced
motion. Keep author-declaration and unchecked-environment qualifications in the
accessible summary and the expanded surface. The popover and unframed detail
requirements section share the same dependency list and safe document links.
Keep the complete requirements section inside Guide, below the detail tabs,
so long declarations never push configuration or capability navigation away.
Compare semantic ranges with the actual running app version, but label only
the version result, never overall compatibility, installed dependencies or
dispatch readiness. Discover metadata belongs to its candidate version; show
the installed version separately and keep configuration bound to the installed
package. Adaptation maintainers are not a substitute for project authors.
Unavailable download statistics are explained in details, not repeated on every
card, until a trusted market measurement exists. GitHub stars and author-supplied numbers are not downloads;
this UI does not add telemetry, dependency execution or installation permissions.

First-run setup is a separate bootstrap surface, not a settings dialog layered
over the conversation. Only a fresh Desktop profile enters it. Reuse the native
project chooser, provider form, language menu, model/thinking and permission
pickers; do not create parallel login or tool-approval policies. Review creates
only a configured draft, and Full Access still requires the normal acknowledgment
before execution. The optional brand introduction must be skippable and honor
reduced motion. Completing or skipping setup mounts the normal workspace fresh.

BTW is an independent temporary right-rail panel, not another Context tab
or a saved conversation. Its bubble-question right-rail icon and standalone
`/btw [question]` open the same surface; the composer has no duplicate entry.
Reuse the shared standard/wide/fullscreen width control, side handle, cubic
motion and instant reduced-motion fallback. Escape restores fullscreen before
closing the panel; close returns focus to its rail icon. Hiding or switching
right tools cancels only its side request; temporary records remain for
reopening until explicit clear or conversation change.
Main task controls remain independent. Main and side composers reuse
`ComposerInput`, the `.composer`/`.composer-tools` surface and
`ComposerActionIcon`, not a separate textarea or copied button treatment.
The compact side composer grows with its
draft and keeps Send/Stop inside its boundary; its shared focus ring surrounds the
composite field with the complete four-pixel gutter. Do not add persistent notes
below the editor. The side composer also reuses the shared context-action row
and upper gradient veil, without a separate horizontal divider. Its bottom edge
aligns with the main composer by reserving the measured main footer space,
including when performance metrics wrap or are hidden; fullscreen uses its own
normal bottom gutter. Drafts still grow independently. Per-answer reported Tokens
remain visible. Usage shows the side-question contribution to local totals and
counts requests with unknown usage separately; neither changes the main session
count or implies a billing amount.
The message selection toolbar offers Ask in side alongside Quote and Annotate.
It opens BTW with the shared compact quote-count entry and focuses its editor,
without submitting a request or moving the main draft/references. Pending
side references expand in the existing anchored quote popover without moving
the editor. Escape dismisses that popover before the parent panel, and closing
the panel hides the popover without discarding pending references.
Side references can be removed or traced to verified source text; sent
references appear with their question. Plain text is for display, Markdown
for the request and source identity for navigation. Combined question/reference
limits reject visibly without discarding user input. Closing keeps pending
side drafts/references; changing conversations clears them.
Selections inside BTW reuse Quote, Annotate and Copy, without Ask in side.
They attach only to the side composer and retain a stable source entry across
history trimming. Main and side annotation ranges coexist without overwriting
each other; hiding the panel removes only its floating markers/highlights.
Side questions use the main conversation's user-message and Markdown typography.
Sent side questions reuse the user timestamp/copy footer without edit/retry.
Live responses reuse the existing responding indicator; settled responses reuse
the shared copy/elapsed/time footer without unsupported branch controls. Failed,
cancelled and length-limited outcomes remain explicit. Timings are local request
observations, not provider-side telemetry or main-task completion signals.
The model row identifies the answer-only/no-tools boundary. Tool invocations
are explicit unsuccessful outcomes, not executed operations or successful
answers; the user is directed to the main conversation for executable work.

Session navigation separates readable history, editable local drafts and
execution readiness. A cold preview supports text selection, copying and
historical disclosures; it never authorizes runtime mutations. Text edits are
stored against the selected session, including overtaken or failed navigation.
The editor keeps its identity, focus and caret through authoritative handoff.
A supported local draft can be reserved before binding. Reuse the first-send
preparation chip and offer a separate Cancel; the shared Send action must not
become a cancel action on a double click. The host waits for the exact selected
runtime, verifies its model, approval mode and tool readiness, and restores
unsent input without discarding newer edits. Navigation or closing the owning
window cancels until dispatch; a dispatched request is never replayed
automatically. An unconfirmed reply must be reviewed before restoring the
draft. The pending draft is in memory like other composer drafts; explicit app
quit warns that unresolved input will not survive. No permissions, commands or
new file imports run from the preview. Full Access never auto-sends a cold
draft; retain it for a manual send after readiness. Use the same toolbar
components and resting paint through binding. Show only the target's known
model, effort, permission and context usage. An unknown value stays neutral;
it does not spin or borrow from another conversation. Preparing Send does
not visually dim the rest of the toolbar. Summary alone can open during
navigation; only verified target history is shown until binding.

The sidebar Schedules icon toggles its view without replacing the active
conversation or its draft. Its pressed state and return tooltip reflect the
current view; explicit `/cron` navigation remains an open action, not a toggle.
The Usage chart icon sits immediately before Schedules in the same utility row.
It toggles the local Usage view without replacing the active conversation or
draft. The brand is non-interactive and the Usage view starts at its own
heading, with no separate return header. Settings and `/usage` still open it.

Initial Usage loading follows [Page Loading](#page-loading). Refreshing
existing data keeps the charts in place and reports activity in the toolbar.

Device Storage has its own entry in the Settings rail before Migration Center,
not in General or the persistent conversation sidebar. Activating the entry
or its search result closes Settings and opens the secondary view in the main
window, keeping the current conversation, draft and tools alive. The
icon-only entry uses the shared tooltip in narrow Settings. Back returns to
the conversation and focuses the Settings button, or the sidebar toggle if the
sidebar is closed. Its quiet breakdown
reports local app and bundled Harness file sizes separately. Partial or
unavailable measurements are not shown as zero. Cleanup items are already
included in the breakdown, not added to the total. The cleanup heading shows
a read-only subtotal from the same scan, not a promise of reclaimable space.
Do not mix a single cleanup result into that subtotal before a rescan.
There is no aggregate clear action. Each eligible row exposes its own inline
confirmation and result. Cancel gets initial focus, and Escape closes that
confirmation before leaving the page. Browser cleanup touches only HTTP cache
in the selected profile. Conversation files, attachments, site data, plugins,
workspaces, runtime compile files and updater downloads are not deleted here.
Existing, directly mapped folders have a secondary FolderOpen icon with a
shared tooltip. Open the exact owned folder in the system file manager; do not
create missing folders or substitute a parent. Browser HTTP caches and mixed
categories do not offer misleading folder links. Logs open the log directory,
not a special folder of eligible files. An unpackaged app has no install
folder and is excluded from the measured total.

Only a scrolled conversation list fades over its top 18px. At scroll origin or
while a list control has keyboard-visible focus, the list stays fully opaque.
The fade belongs to list content, never the fixed sidebar action buttons.

Sidebar search expands from its existing icon anchor and filters non-archived
session metadata locally: title, first prompt, project name and directory.
Whitespace-separated terms can match different fields; no full-history scan is
performed. Results retain pinned/project grouping and saved ordering. Matching
groups expand temporarily without writing disclosure preferences; clearing or
closing search restores the original groups. Filtered results cannot be reordered.
Search never selects a conversation, discards a draft or launches a runtime until
the user explicitly opens a result. Escape dismisses search and restores trigger
focus, except during IME composition. The composite field retains the shared
four-sided focus outline outside its animated inner clip.

The original sidebar search disclosure also contains an AppMenu label selector.
The selected label and metadata terms must both match; either may be used alone.
Closing search clears both. No label-based groups appear in the default tree.
The separate chat-history search keeps its existing search scope.

The sidebar's secondary chat-history search opens a dedicated main view using
the upstream local index. Its entry unfolds below the anchored search field,
displacing the conversation list by exactly its disclosure height; closing
restores the original list bounds without reserving blank space. It preserves the existing metadata filter and original
conversation, draft and tool instances. Native bounded batches are grouped by
conversation, with explicit archive/project/time scope and coverage limitations.
Opening a hit first reads the saved history without starting a runtime; matching
entry identity scrolls and highlights in the shared transcript component. Missing
branch/compaction targets retain an explicit current-context fallback. Returning
restores result scroll and focus. Background indexing refreshes retain results
without stealing focus; fallback and failed queries remain distinct from no matches.
Original tool panels are temporarily hidden, not terminated, and pending approvals
retain an explicit return entry. Only Open conversation performs normal navigation.
Message-level hits use Open and locate, carrying saved entry identity and query
into the authoritative transcript. Scroll to the matching line when rendered,
retain keyword highlighting and a compact Back to results / Locate again band.
For messages with several text blocks, choose the block containing the query.
Paginated text reveals the matching page before marking and scrolling; explicit
repeat location reveals it again, while ordinary snapshots retain manual paging.
If only the message can be found, distinguish that from a visible keyword match.
Returning preserves filters and result scroll/focus. Snapshot refreshes must not
re-scroll or steal focus; explicit repeat location must not restart a runtime.
Missing current-context targets stay explicit, never seek a similar array index
or replay another branch. Ordinary navigation clears the search-location band.

Compact process singletons show the original thinking/tool disclosure directly,
without a second heading or indentation. Stable keyed members retain manual
expansion, output controls and focus as siblings arrive or leave. Multi-member
groups keep the existing summary and failure/approval boundaries.
Transcript disclosure chevrons sit immediately after labels/timing, before
previews. Thinking and ordinary tool details share a 240ms cubic height/opacity
transition in both directions; closed content is inert and tool output mounts
on first expansion. Reduced motion bypasses these transitions.

Summary retains its compact floating layout and repository overview. Its header
shows canonical task completion and agent-record counts. Its activity indicator
responds immediately to live conversation execution, without waiting for summary
polling; otherwise it reflects in-progress tasks or running agent records.
Missing/stale summary data is unknown unless the live conversation is running.
A task progress track uses completed
tasks only; empty plans have no percentage. Agent records reuse existing read-only
Subagent/Workflow inspectors, without execution controls or invented legacy
completion. Existing task completion animation and theme tokens remain shared.
The activity dot breathes in the accent color while running, settles to green
only when nonempty task/agent records have all succeeded, and stays muted while
idle. Pending, failed, stopped and skipped records never imply completion.
Header task counts use the shared checklist icon; MCP uses the official mark.
Summary agent rows are scoped to the latest visible user/Goal/Cron turn, plus
registered background tasks still running or queued from earlier turns.
Late results retain their dispatch turn. Historical transcript agent calls are
collected into one initially collapsed disclosure per response, with the same
cubic native-details motion and existing inspector links; live background calls
stay visible. This changes presentation only, not stored history.

Visible upstream `custom/step-cron` messages use an inline scheduled-task source
disclosure, not ordinary assistant prose or a user bubble. Its clock icon and
source label use the theme accent; instruction preview and recorded message time
remain muted. All complexity presets retain it as a process-group boundary.
The shared DisclosureChevron stays anchored through cubic height/opacity motion,
with inert collapsed details and a reduced-motion fallback. Missed one-shot
notices are labeled separately and preserve their original batched text.
Show only supplied metadata: ordinary fire messages do not include planned fire
time, so do not infer one from the current task or cron expression. This is a
trigger source, not a success outcome or a new scheduler.
Each visible native Cron notice starts an independent response turn, never a
synthetic user bubble. The preceding response retains its own footer, timing,
artifacts and completed Plan/Goal ownership, including while Cron is running.
Cron does not inherit a preceding user's model-change note or current workflow.

Scheduled-task creation defaults to durable storage, independently of recurrence.
The storage radio group names both durable and temporary choices, preserving the
choice when changing hosts. An untrusted host blocks durable submission with
explicit `/trust` and manual-restart guidance, never a silent temporary fallback.
Temporary creation and task details disclose loss on host exit/application update.

Scheduled-task recovery is an inline disclosure anchored to its detail-page action,
with cubic height/opacity transitions and a reduced-motion fallback. It uses the
shared AppMenu and DisclosureChevron for existing same-project conversations.
The review shows the current account, model, Ask policy and full project-wide task
prompts before activation. Association and recovery are marked Beta; an association
is not exclusive upstream ownership, and offline records never appear as running.

Scheduled-task pause/resume and editing are Windows Desktop Beta actions in the
existing detail footer. Editing unfolds inline with the shared cubic transition
and returns focus to its trigger; it retains task identity and the original
deadline. Paused records are labeled separately from offline hosts and excluded
from the scheduling count. Recovery review can explicitly authorize bounded
automatic restoration, default off, with an additional acknowledgment for
unknown execution history. Revocation remains available in the task detail.
Execution/recovery records use the shared native disclosure and chevron, inert
when closed, with reduced motion; the project history remains available after
one-shot tasks disappear. Delivery, unknown outcomes and recovery are never
rendered as successful execution.

In session-owned Cron, the same review disclosure authorizes background wake for
the original conversation, not the project. An online owner can be authorized
without restarting it. Offline owners remain visibly offline while waiting for
their wake window; show a separate authorized, blocked or revoked state without
counting them as running. Revocation stops future automatic wake, not a live
scheduler. An automatic wake never changes the viewed conversation.

The current scheduling host's name has a compact adjacent icon shortcut with a
keyboard-accessible tooltip. It opens only that live runtime through the shared
conversation navigation flow, without creating or restarting a session. Offline
hosts retain a disabled shortcut; association remains a separate Beta record.

Session Status shares the existing Context inspector as a two-tab surface,
without adding another right-rail button. Context is the first and default tab;
the Context rail button always returns to Context. Status follows it and opens
only through explicit tab selection or `/status`. A standalone `/status` opens Status
locally, including during a running task or before a draft has a worker.
It never submits a prompt, consumes launch options, creates a session or queries
account services. Runtime model/thinking values remain separate from next-turn
selections. Account method, region and numeric identity come from a local
allowlisted projection of the applied Desktop credentials; custom providers do
not inherit the official account identity. Disconnected values are explicitly
last-known. The existing inspector sizing, dismissal and cubic motion apply.
The primary Status view also shows runtime activity, actual Plan mode, separately
reported Desktop/native queues and project trust. Unknown or failed diagnostics
are not treated as false. A default-collapsed Details section shows the runtime
version and its source, source commit, embedded Node version, sanitized HTTP(S)
endpoint and loaded instruction paths without their contents. A source-default
version is labeled as such rather than inferred from the pinned release.
Diagnostics reuse the read-only summary RPC only while Status is mounted;
late results from another session are ignored. Refresh retries failed reads.
Details use an inert collapsed body, cubic disclosure and reduced-motion fallback.

Active working labels and total elapsed time share one continuous purple/pink/coral/gold text gradient with slow flow and subtle cubic brightness breathing. Elapsed time is slightly quieter and retains tabular digits. Light theme preserves the exact brand palette without black mixing, outlines or shadows. Pale brand fills on white do not meet 4.5:1 text contrast; this preview prioritizes the requested palette fidelity and must not be represented as contrast-compliant. Reduced motion keeps a static gradient and forced-color mode restores system text colors. This treatment is limited to the working line and its Plan-review action, not prose, task footer controls or performance metrics.

Pending model responses use a five-pixel cross whose center lights before its four arms fade outward. Context compression uses a downward matrix sequence (row-major cells 1235, 4568, 789, then 2) with cubic interpolation. Both remain in the same fixed footprint and crossfade with the other modes; reduced-motion retains a static shape. Response waiting follows request/turn start until output arrives; compression follows the runtime's compacting flag. User approval waiting still takes precedence.

The centered performance strip below the composer contains only duration, estimated output TPS, input/output tokens and cache-hit rate, in that order. The first three use Timer, Zap and Database icons with keyboard-accessible application tooltips; cache-hit rate retains its label. Unknown measurements are not displayed as zero. TPS weights completed responses by their locally observed first-to-last nonempty output-delta duration (text, thinking and tool-call arguments); responses without reported output tokens, sufficiently long streams, or successful completion are excluded. It is a received-stream estimate, not server-side decode telemetry or whole-task throughput. No TPS is guessed from character counts, and model request latency, tool execution and approval waits are not part of its denominator.

The transcript's working indicator uses the five-pixel Step Code silhouette on a 3 by 3 grid. Execution and prose use clockwise pixel flow with an anchored center; thinking uses a slower perimeter-only orbit. Actual stream events select thinking versus execution, while an authoritative approval or Plan review takes precedence and shows a brand-gradient pause made from the six pixels in the two outer grid columns, breathing gently on a 3.2-second cubic cycle without moving. The three layers crossfade with cubic easing in one fixed icon box; reduced-motion disables flow, breathing and transitions. Total run elapsed time sits beside the existing working label without adding a new status row. Completion removes this active indicator and preserves the existing task-state footer controls. Composer bottom spacing is reduced without changing its editable area or tool-button hit targets.

While a task runs, its launch-state entry remains beside the working pulse. When idle, the retained entry shares the final response's footer row: copy, branch, elapsed time and timestamp stay hover/focus-revealed on the left, while task state stays visible on the right. Idle details unfold downward along that right edge, extending leftward within the transcript width; active details retain their pulse anchor. Expanded Goal details survive the transition from pulse to footer. A turn without a renderable response retains a standalone fallback so Goal management remains accessible.

Plan, Goal and Ultracode footer entries share one persistent trigger component with consistent height, spacing, disclosure chevron and semantic outcome colors. Their visibility does not depend on hovering the response. Each entry retains its own existing detail surface and history ownership; shared presentation does not merge task lifecycles.

Ultracode workflows also retain a right-aligned current-turn summary after the parent task ends. It displays the reported outcome and opens the matching Orchestration inspector; clicking again closes it. An unfinished snapshot after turn end is explicitly unknown, not completed or still running. The summary never arms a new send and disappears on the next unrelated user turn. Goal and workflow entries can coexist without duplicating the workflow's progress control.

Completed Goal state is historical, not a current pulse mode. Its footer anchor is derived from the active history branch's user boundary at first completion and remains there across later prompts and completed-state edits. Exact saved entry identity is preferred; an unambiguous timestamp handles in-flight inputs before identity enrichment. Missing or ambiguous ownership never attaches a completed Goal to the newest response. Only an active Goal can supply Goal-scoped Ultracode status for the current task.

The permission menu groups optional task launch controls above three upstream permission tiers: Ask, Approve for Me and Full Access. These are tool-approval policies, not thinking levels or task modes. Plan and Goal are mutually exclusive user selections; Ultracode is independent. There is no Normal mode or default task chip. Draft choices do not create a worker or history until submission. A compact icon-only control immediately to the right of permissions shows pending launch choices only; submission consumes them. Active Goal, Plan and single-task Ultracode appear beside the working pulse instead. Goal details unfold downward inline from that anchor, with matching cubic height/opacity entrance and exit rather than covering preceding conversation. Paused and completed Goals retain a quiet entry without a running dot. Plan pauses an existing active goal without deleting it, and returning from Plan does not implicitly resume it. Selected Ultracode applies to one task, or to the whole Goal when combined with Goal, without enabling native session-standing authorization. Explicit native standing commands remain separately identified. Goal controls and counters mirror the upstream active-branch snapshots, without a renderer scheduler or invented completion evaluator.

Full Access uses the native risk acknowledgment with localized presentation and unchanged upstream response values. Cancel is initially focused and Escape cancels. Session-only and remembered grants remain distinct; explicit tool deny/confirm rules still apply. A draft selecting Full Access first adopts its worker so the acknowledgment is visible before the first model request; cancellation restores the composed input without sending it. Unanswered risk requests expire after at most two minutes. Worker reconstruction and branching never replay a Full Access command or inherit a transport-local grant; the new native worker restores only its own authoritative permission state. Retired read-only, bypass and autopilot settings resolve to Ask rather than silently gaining authority. Cross-session delivery retains its separate exact-target/text approval in every tier.

Settings use one centered, fixed-size secondary window: 1060 by 740 pixels, bounded by the application viewport. All categories, including providers and archived sessions, share this shell instead of resizing it. The full application, including its titlebar and window controls, sits behind a softly blurred backdrop with a low-opacity black tint that never becomes a white veil in dark mode. The form surface stays opaque for readability. The titlebar is inert until settings finish closing. Navigation and content scroll independently. Narrow windows retain icon navigation and bounded content. The selected category has a restrained rose tint, content changes fade without moving the frame, and matching entrance/exit effects preserve the blocking layer until dismissal ends. Reduced motion bypasses dismissal animation. Switching categories keeps navigation focus and resets the content scroll position.

Adding a provider opens an in-place picker beside the saved providers. Brand tiles use local marks and collapse to one column as the available content width narrows. A brand with multiple connections stays in place and unfolds full-width connection rows beneath its tile row. Show the credential source and distinguish pay-as-you-go access from subscriptions. Height, opacity and the shared chevron use the same 240ms cubic transition, with an instant reduced-motion fallback. Choosing a preset opens an unsaved draft in the existing provider form, with an empty key and unchanged model selection. Creating a custom provider remains available in the picker. Returning restores the relevant brand or the Add provider button; unsaved edits still require explicit discard.

Use switches for one or a few independent on/off settings, such as enabling a
role. Reserve checkboxes for selecting items from a set, such as allowed tools.
Reuse `SettingsModelPicker` for model selection and the `ModelEffortPicker`
slider for reasoning effort instead of generic dropdowns.

In the settings model picker, place routing policies first, then dedicated
services, then the shared `ModelPickerList` groups. Omit the policy heading
for a single choice. Separate the special groups with spacing, not rules,
and hide them during model search. Preserve the shared list's favorites,
provider dividers, selected-row background and keyboard navigation.

Only the leading icons carry policy colors: use `--primary` for following
the default or inheriting the conversation model, `--danger` for Off and
`--muted` for keeping previous settings or choosing a dedicated service.
Keep labels neutral. The trailing check always uses `--primary` to indicate
selection, including when Off is selected.

Migration Center keeps the Settings rail and opens with the source picker.
Sources reuse the provider tiles and single-column breakpoint. A source opens
its scan and review in the same pane under a breadcrumb; returning restores
focus to its tile. Reopening that source restores its review and selection.
Sessions and Skills are independently opted in, with neither preselected.
Scan reads only the checked types. Their location overrides stay separate in
an inline disclosure. When both have results, text tabs switch between lists
without losing reviews. The settings pane scrolls the candidates; the result
tabs and primary import action stay together and dock flush beneath the settings
header, with an opaque background and no list content visible above them.
Missing defaults and pending database writes have distinct recovery guidance.
Previous Desktop archives still require explicit file or directory selection. Source
paths and destination projects are distinct. Foreign paths never prefill target
projects. The batch journal remains accessible from the source directory.
One confirmation shows selected session destinations and reviewed Skills
together. Review `SKILL.md` and supporting files as source text. Resolve
conflicts by renaming or skipping and report outcomes independently. Published
Skills start Off. Day-to-day single-folder import remains in Skills settings.
While a selected Skill still needs review, the next-review action reuses the
approval background sweep, with stable text and a static reduced-motion highlight.

Web search is a separate Settings category. The configured service rail stays in place while the settings pane switches between priority, the two-column preset picker, and a connection draft. Reuse provider marks, switches, chevrons and cubic transitions. Saving a connection does not enable it unless selected. Step Plan is first by default; an explicit order is retained. The fallback switch discloses that a query can reach the next enabled service. The transcript's existing tool details show the actual attempt path, not the configured order.
The priority list follows the shared [Drag And Drop](#drag-and-drop) pattern.

Pay-as-you-go and official API subscriptions use separate saved connections and
credential scopes, even at a shared address. The selected preset, not the
address or display name, identifies billing on shared routes. Do not infer
billing for an existing unclassified connection or fall back to a different
connection. Show billing in saved connections and the model picker.

Skills settings group searchable local and plugin entries alongside a bounded
detail pane. Narrow settings show list or detail in place; Back restores focus
to the selected row. Detail keeps Markdown and exact numbered source views of
`SKILL.md`, with supporting files in a separate tab. Plugin resources are
read-only. Desktop-owned edits have explicit Save and Cancel, retain drafts on
failure, and use confirmation for destructive actions. Import uses the native
folder picker. File reads and writes are scoped to the selected Skill by
opaque identity; the renderer never opens a filesystem path.

Invocation uses the shared selector (`AppMenu` and `DisclosureChevron`):
Automatic permits model discovery, Manual only keeps the slash command without
model discovery, and Off excludes the Skill from new runtime loads. A save
updates configuration without restarting a session. Restart is an explicit,
guarded action for the selected session only; the separately listed session
commands reflect that session rather than the saved configuration.

Settings > About is the final category and replaces the standalone Updates
entry. Center the canonical product mark, themed wordmark, third-party
description and the two GitHub links. The mark and wordmark share one website
link with a subtle hover shadow and a visible keyboard outline. Show the
running Desktop version and bundled Step Code source baseline in separate
columns. Baseline labels come from the packaged source pin, not the release
feed; an unknown pin keeps its commit without a guessed version. Copy sends the
full source commit. The existing update controls sit below the identity block
and retain the existing check, download and installation behavior. When an update
is available, a compact accent-colored Update button at the right end of the
sidebar utility row opens About. Otherwise omit it. Settings keeps its normal
destination without an update dot. Update search still leads to About.

Settings search fills the header span from the category rail to the close
button, without resizing the dialog or clipping the shared focus outline.
It matches built-in category names and indexed option labels and aliases in
both languages, never configuration values or instruction contents. Results
occupy the existing content area while keeping the current category mounted.
Clearing the query restores that category. Opening an option moves focus and
scrolls to its stable target with a brief highlight, without applying the
setting. Reduced motion keeps the highlight static until it clears.

Artifact and web-reference entry points also close the right panel when it already shows that target. External application actions and explicit file refresh remain commands. Hiding a panel preserves its reading state, browser tabs and terminal processes. Local HTML reactivation selects its existing browser tab without reloading it; the browser refresh command remains available.

Resizable inspectors share a subtle single-line grip centered on their left boundary, with a larger invisible pointer target and no tooltip. Drag geometry follows the pointer and release snaps to existing presets; a long drag may cross multiple presets. Closing requires dragging at least 100px beyond standard width. Browser, file and terminal use standard/wide/fullscreen; context, changes and subagent use standard/fullscreen. Conversation navigation is excluded. Click opens an anchored in-app size menu; keyboard left/right expands/contracts. The browser yields its native surface while the menu is open. Reduced-motion preferences disable the settling transition.

Current-runtime single background-agent details offer a compact follow-up
composer using the actual ComposerInput, composer surface and ComposerActionIcon.
The native current turn is not interrupted; retained completed children continue
their original conversation. Per-lane drafts stay separate from the parent.
Queued/started are delivery receipts, never completion claims. Stale,
disconnected, settling, missing and parallel/chain records cannot send.
Unconfirmed delivery retains the draft without automatic retry. The composite
focus ring keeps its full four-pixel gutter inside the scrolling inspector.

The thinking fader animates one inherited position and resistance value for both
the thumb center and gradient fill edge. Their geometry uses the same inner
travel distance, including borders and well insets; neither element runs an
independent positional transition. Thumb deformation follows that same resistance.
Discrete stops, release-only drag submission, wheel and keyboard selection remain
unchanged. Reduced motion disables the shared transition at its source.

The composer model/effort picker remains enabled while a task runs. Choices made during execution are scoped to that worker and shown as the next-task selection; the secondary view displays a quiet "Applies next turn" state. They apply before the next fresh task, including Desktop FIFO dispatch, while steering retains the active configuration. A confirmed switch is a noninteractive client timeline note before the new response, with a 14px ArrowRightLeft icon, accent semibold upright label, muted regular monospace old model, gray arrow and ink semibold monospace new model. It has no card, disclosure or tool identity. Observations persist separately from Step history and never become model context.

Model and effort changes update only the owning draft or runtime. Do not refresh
the history catalog for a picker selection. Idle runtime changes still await
Step Code confirmation; an immediate send waits for the pending choice.

If the saved model is unavailable, the opened conversation keeps its history
and editable draft. Its model trigger opens the same model list, with the saved
model ID, reason and a provider settings entry. No provisional default is marked
selected, and execution stays blocked until Step Code confirms an available
model, either by restoring the original configuration or by explicit selection.

The model list expands upward from the fixed bottom edge to at most 510px,
bounded by the room above the trigger. If even the compact view cannot fit above
and there is more room below, the popover opens on that side instead. The thinking
and parameters views retain their compact size when room permits. Back and search
share one compact row above the internally scrolling list. Opening focuses search; returning restores focus
to the model heading. Explicit Favorites appear first when present, without
duplicates. Other models are grouped by connection identity, not display name,
with the built-in Step account first among providers. Group headings show the
connection label and billing when known and stay visible while scrolling.
An independent star adds or removes a favorite without selecting a model or
closing the picker; the selected checkmark remains separate.
Monochrome marks follow the actual connection, never the model name or catalog
binding. The built-in Step account and recognized Step API connections use
the bare five-square mark. Unrecognized providers keep a neutral
mark. Marks do not replace connection labels or billing text. Keep the existing
mark fade on the model card.
Favorites retain their saved order and provider/model identities in Desktop
preferences. Runtime activity never creates or reorders them, and earlier recent
history is not converted into favorites. Unavailable favorites are hidden but
retained, and labels always come from the current catalog. Search matches names,
IDs and providers, preserving connection groups and deduplication.
Saving failure is explicit and retryable. Up/Down and Home/End navigate the current
button column; Left/Right move between selection and star controls. Reordering
preserves star focus unless the user has moved it elsewhere. Visible focus,
existing panel motion and reduced motion are shared. IME-composition keys do not
navigate or dismiss the picker. Favorites do not change default models, next-turn
choices, account identity or billing routes. A secondary management view remains
outside the picker.

Automatic continuation shares that timeline-event styling, with a 14px RotateCcw icon, an accent semibold upright label and a muted interruption reason. It records a requested attempt, never confirmed recovery or a specific network diagnosis. The Windows runtime preserves the original input/start pipeline and model instruction but stores a structured `step-auto-resume` custom message, not a human-authored turn. Rendering and replay require its versioned source metadata; no English-text matching rewrites old history. The note has no user bubble, editing controls, disclosure or activity animation, and its internal instruction is excluded from copied assistant prose.

Loop protection is a task decision above the main composer, not a generic error or approval. Show the recorded reason, an explicit one-shot request to try a different approach, details and dismissal. Real approvals take precedence. Dismissal acknowledges just this stop without changing saved history or stopping background work. A locally requested attempt uses the same quiet timeline styling with a Route icon and a versioned Desktop receipt, distinct from automatic continuation. Never infer a request from prompt text alone or imply successful recovery.

Session selection uses a latest-target queue in the main process. Preparing cold history does not activate it or clear unread state; only the newest prepared target may commit. The sidebar and title identify the pending target immediately, while an uncached target shows neutral transcript placeholders. Recently viewed histories may appear from a bounded, disposable, inert reading cache during reconnection. That cache never restores runtime controls or approval requests. Once painted, the same target transcript takes the live snapshot in place with no second entrance animation. Retain the visible message at its pixel offset across bind and reflow, or follow the tail if it was already followed. Reading position uses a persisted message anchor plus relative offset, with scroll-top fallback and user-scroll override. Background task output invalidates cached history rather than presenting cached runtime state as live.

Saved model and effort are per-target, independently resolved from explicit
selections on the active branch. The preview stops spinning as soon as the
bounded lookup settles. Without a saved value, report it as unconfirmed until
the runtime supplies it. The standard composer toolbar stays mounted across
reading and runtime bind, with the original control sizes and interactions.
While startup blocks edits, a confirmed target permission keeps its usual
color without waiting for the model preview. Display only the target model
and effort; an unknown value stays neutral. The preview does not grant
execution readiness.
If the bound session's saved model is unavailable, the model picker can select
a replacement without making the composer ready to send.

The delayed sidebar loading ring stays fixed at 12px and cannot inherit title-span flex growth. Closing the browser preserves the shared cubic layout-reservation transition so the conversation returns smoothly. Native webpage content hides immediately because its opaque surface cannot follow the shell fade; switching to another panel still releases the outgoing reservation immediately.

The home screen and all user-facing new-session controls open a proposed session, not a runtime or sidebar entry. Global New resumes the latest nonempty unsent proposal with its original project; without one, it inherits the viewed session's registered project or independent status. Project-level New selects that project. The central searchable project picker offers remembered projects, a native directory chooser for a new project and an independent-session option. Choosing a directory remembers the project without creating a conversation; canceling the chooser leaves the proposal unchanged. Leaving the proposal for existing history keeps its text, quotes and attachments in the desktop process without creating history or an independent folder. Proposal drafts survive navigation and renderer reload, not app exit. The first nonempty send creates the worker and then submits the captured message once; failed delivery restores the input. Independent folders under Electron userData `workspaces/independent/` are allocated only at that point and are not project entries. Model and permission selection before sending live in the proposal, using safe model metadata from the Desktop-owned management process. The headline types from left to right with a solid block cursor; its full-width placeholder prevents layout movement, and reduced motion displays the entire text immediately. Restoring history preserves its category. The File menu opens the active session folder; the composer does not duplicate this action.

Session navigation remains available during execution. Viewing a different session does not stop or replace a running worker. Seven-pixel sidebar status dots sit in the empty gutter beneath each group icon, outside the session selection background. Titles use the original nine-pixel padding, without a second empty status slot inside the row. Running uses the transcript's rose pulse; blue means a successful background reply is unread, not merely that history completed. Opening the session clears its unread dot, and completion in the currently viewed session is already read. Unread flags belong to session IDs and survive worker recycling within the app lifetime; they are not inferred from restored history or persisted across app relaunch. Interruption/failure or approval waiting uses static yellow with distinct accessible labels. The dots have no hover tooltip. Reduced-motion disables the pulse. Successful foreground or background task completion plays the supplied camera-dial WAV once; manual stop, failure, crash and history restoration are silent. Resident-session navigation returns the main process's live worker cache immediately and refreshes full history, models, statistics and the catalog after the initial paint. Cold sessions still need worker startup. The composer, stop action, permissions and model controls belong to the viewed session; drafts, quotes, attachments and reading position survive navigation and idle-worker recycling. Background approval never opens over another conversation. A foreground approval can be deferred with Review later and reopened from an inline notice without cancelling it. Shared account/MCP changes remain guarded across all running sessions, and quitting confirms stopping every background task. Same-directory concurrent sends proceed directly without a generic confirmation.

Tagged sessions show one label icon in the existing activity gutter, without
changing title position or row width. The manual Red, Yellow and Green statuses
are mutually exclusive and take precedence over the first ordinary label in
that slot. The runtime dot moves to the icon's top-right corner and retains its
existing color, pulse and accessible meaning. Untagged rows keep the original dot.
The row's accessible description includes all assigned labels.

The session context menu places five recently applied labels above the existing
commands. The final chevron opens all labels to its right, with a viewport-safe
fallback. The same panel hosts custom label creation with four pages of icons.
Opening the panel, changing its view, and applying or removing a label use
cubic motion with a reduced-motion path. Labels are local Desktop preferences
keyed by session ID; renaming, moving and archiving do not remove them.
SSH sessions use the same label picker, recent choices, custom labels and
search filter. Assignments are local to the host, project and session tuple,
separate from local IDs. Labeling a listed session needs no remote write.

Session workers append shared-workspace collaboration guidance through the runtime's existing system-prompt option. This preserves product and project instructions and does not alter visible user prompts. Agents are instructed to inspect Git state, re-read before narrow edits, preserve others' changes, stage only their task's paths or hunks, and ask about specific ambiguous overlaps rather than treating concurrent activity as a blocker. This is behavioral guidance, not file locking, an ownership registry, worktree isolation or automatic shared access to other conversations. Existing tool permission approvals remain unchanged.

Settings > Global instructions edits the Desktop profile's native global context file under Electron userData `step-runtime/agent/`, normally `AGENTS.md`. Existing context files follow the runtime's discovery order (`AGENTS.override.md`, `AGENTS.md`, case variants, then `CLAUDE.md`); editing uses the active file instead of silently shadowing or replacing other files. The main process owns bounded UTF-8 reads, serialized revision-checked saves and atomic replacement, and refuses linked instruction files/directories. The renderer receives text and an opaque revision only. Instructions are plaintext preferences sent to the configured model, not credential storage or an access-control boundary.

Global instructions supplement the native product prompt, Desktop collaboration rules and project context, without changing user messages or permissions. The runtime loads global context before ancestor/project context; this ordering is not a guarantee of model obedience or a new enforced instruction hierarchy. Saving does not reload, stop or mutate resident conversations. Newly started runtimes, including restarted or cold-restored history, load the current file; navigating to an already resident conversation retains its loaded context. A configuration save excludes older empty workers from new-session reuse. The editor retains unsaved text across settings tabs, supports save/discard/clear/reload, and preserves local edits on revision conflict. Clearing is persisted only by Save. No personal CLI profile or upstream runtime source is modified.

Desktop-owned extensions expose explicit peer-session tools through a main-process loopback broker. Listing covers resident sessions in this Desktop profile, not cold history; reads return recent user/assistant prose only, never reasoning, tool payloads or images. Reads neither navigate nor clear unread status. Peer text is reference, not an instruction or authorization from the user. Sending one message always requires a source-session confirmation displaying the exact target, folder and text, even in bypass mode; read-only sources cannot send. Background confirmations stay with their source conversation and can be deferred. Accepted messages queue behind an active turn or start an idle peer; there is no cross-session interrupt, stop, broadcast or automatic reply loop. Delivery acknowledgement is not task completion. Tokens are per worker, revoked at disposal and never exposed through the renderer bridge.

Session context menus provide Copy session reference through the existing main-process clipboard bridge. The stable `stepcode-desktop://sessions/<sessionId>` reference contains no filesystem path or broker credentials. Copying does not navigate, clear unread status or require an idle agent. Known local references display the current session title and shared link accent in conversation prose and the composer. The reference label stays on one line, with a width cap and ellipsis for long titles and a shared tooltip for the mapped name. Code samples and unrecognized references keep their source presentation. The editable prompt, message copy and saved history keep the original reference. Peer-session tools accept either this reference or the raw session ID; the list tool returns both. References do not register a system URL handler, navigate on click or grant access to another Desktop profile.

Sidebar navigation follows Codex-style grouping: independent sessions appear in their own collapsible section, followed by remembered project directories with indented history rows and per-directory new-session actions. A session's history cannot create a project entry by itself. Session dates and message counts live in tooltips. Session names use the explicit name, then the first user message, in both the sidebar and title bar. Project context menus open the directory in Explorer and rename its displayed label without moving the folder. Session context menus rename, archive, copy references and branch sessions. Sidebar Branch copies the selected saved, idle session's complete persisted history through the upstream SessionManager API before loading it in a new worker, so restoring a cold source cannot append metadata to the original. It does not open/read-mark the source. The new session inherits effective permissions, keeps the same workspace, uses a unique branch name and leaves drafts and other active tasks intact. Empty, running and approval-waiting targets cannot be branched. This does not create a Git branch or isolate project files.

Edit project in the project menu opens a native dialog with a primary source and
optional additional folders. Use the native directory picker and keep changes
in the dialog until Save; Cancel and Escape discard the draft and restore
trigger focus. A conversation belongs to at most one sidebar project even when
multiple projects reference the same folder. Changing the primary affects the
default working directory for new local conversations, not existing working
directories, grouping, or running processes. Context > Status shows the working
directory and available additional sources separately.

Source paths are context for subsequent local turns, not extra tool permissions,
project trust, instructions loaded from additional folders, or copies in an
isolated worktree. Remote sessions, external tasks, and Cron turns retain their
own execution scope. Removing a source does not delete files or move history.
Changing the primary retires the old directory's Desktop Hook grants; extra
folders never grant Hook authority. If isolated worktree conversations still
depend on the original primary, keep it registered and show an inline error
on Save. Additional folders remain editable.

When the unfiltered Independent sessions section is empty, its heading opens an
independent proposal via the same action as File > New independent session.
This does not create a worker or saved history. The icon and zero count stay in
place; the tooltip and accessible description name the action. A search or label
filter never turns the heading into a new-session action.

Independent sessions always remain the first sidebar section, followed by pinned projects and ordinary projects. Archived sessions live only in Settings > Archived, grouped by project with an independent-session group, search and project filtering. Opening an archived title does not restore it; Unarchive returns it to its saved sidebar group and manual order. Single-session and all-archive permanent deletion execute directly without a secondary confirmation. The current session, active tasks and non-archived IDs are protected; deletion unlinks validated Desktop-profile JSONL history only, never project files. Project context menus pin/unpin whole projects; the pinned heading has no add-project button. Projects always have a persisted fixed order, and reopening a project cannot promote it. Sessions default to persisted manual order; General offers manual or recently updated first without discarding the saved manual order. New sessions enter at the top of their own group without reordering older rows. Primary-button long press drags sessions within their group and projects within their pinned/ordinary section, with a compact label preview, insertion line and edge scrolling. Drag completion never activates the row. Escape cancels; Alt+Up/Down provides keyboard reordering. Switching sessions or receiving output does not disturb manual positions.

Project More actions > Worktrees (更多操作 > 工作树) opens a secondary main view with the sidebar still available. It lists only this project's persisted DFSC task worktree bindings. Each row separates the recorded session and its runtime activity from the branch, selectable folder path, and Git status. Refresh reads the working tree and counts commits reachable from the task's HEAD but not the project's current local HEAD. It does not measure unpushed commits or prove a task was merged. Keep unavailable Git status and missing session history distinct from clean worktrees. Folder opens revalidate the chosen project's stored binding; conversation opens use the existing navigation and never unarchive a session. Back and Escape leave the conversation draft intact and return keyboard focus to the opener where possible. This view never merges, removes or archives anything.

Session-operation notices occupy the second row below the window bar and center within the main conversation view, not the whole window. Content-sized neutral bubbles enter with cubic easing and follow sidebar/right-panel layout changes. Archive includes View and Undo; Undo restores the session and replaces the same bubble with normal text and a small green check, removing its actions and smoothly reducing its width without repeating the entrance. Success expires after three seconds, with hover/focus pausing. Copy and branch use the same surface. MCP warnings use an amber icon, retain the original diagnostic and provide View MCP; full diagnostic history stays in Settings. Reduced-motion skips the entrance, resize and content fade.

Remote preparation is not a global notice. Only a confirmed Remote preparation blocking a local session navigation gets a neutral speech bubble above the sidebar Remote icon after one second. The main process identifies Feishu recovery, ordinary Feishu session preparation and external-agent task preparation separately; connection status alone cannot select the wording. The bubble names the latest selected local conversation and keeps one lifetime per preparation across repeated selections. Dismiss and Escape hide the bubble without cancelling navigation; hover or keyboard focus can reveal it again while waiting. Completion removes it without a success toast. Settings, project-removal dialogs and a collapsed sidebar hide the bubble. The close control retains visible keyboard focus; reduced motion disables the entrance and spinner rotation. Loopback listener restoration and read-only plugin status queries do not show this hint.

Windows chrome: a 46px application-owned titlebar follows the active theme. A sidebar toggle and File, Edit, View and Help menus occupy the left side; the active session title occupies the flexible drag region, capped at 300px and truncating sooner on narrow windows to leave drag space while retaining the full title in a tooltip. Runtime restart and session statistics remain available from the View menu instead of occupying a separate conversation header. The three 46px window control buttons are excluded from dragging. Window close preserves running-task confirmation. Layout content and modal overlays begin below the titlebar. The transcript fades softly into the composer; a square scroll-to-bottom control appears while the reader is away from the latest message.

The right edge has a permanent narrow tool rail, with Summary above Conversation navigation and tooltips to the left. The conversation keeps native scrolling but hides Chromium's track, replacing its visible thumb with a trackless full-height drag handle. A separate, fixed-pitch user-turn ruler follows the reading position and fades distant turns. Marks preview the turn on hover/focus and scroll to it on click. A navigation panel lists those turns with the original user-message timestamp always visible below each preview, aligned right, using local month/day and 24-hour time. Missing or invalid timestamps are omitted, not replaced by the current clock. A summary panel reserves the same space but has no invented summary data yet. Wide windows allocate layout width for an open panel, while narrow windows overlay it. The existing tool details panel uses that slot instead of stacking another panel. Switching back to a conversation restores its Summary, Browser, Conversation navigation, or Context selection (including the selected Context/Status/CLM tab), or its explicit closure, after navigation resolves. This is window-lifetime presentation; browser tab ownership is defined separately below. Panels tied to a specific file, diff, terminal, agent, or side question do not automatically reopen.

The bottom gear on the right rail opens the anchored configuration popover.
The user can hide built-in shortcuts or pin installed bundled frontends that
declare `sidebar`. The host renders the shortcuts and owns their clicks. The
rail, list and drag preview share each entry's icon: use the installed package's
validated PNG for plugins, with the generic plugin icon as fallback.
Visible entries have a dedicated grip, an insertion line and edge scrolling.
Save on drop; Escape or release outside the list cancels. Alt+Up/Down on the
grip moves one slot and retains focus. Hidden and unavailable items keep their
saved slots. Default and reset preserve the existing built-in order with no
plugin pins. Keep the gear reachable while the shortcuts scroll.

Rail layout belongs to the Desktop profile, not to a conversation or an author.
An update may retain a pin for the same recorded installation and entry;
installing a package does not create a pin. Hiding or unpinning a shortcut does
not close its page or remove other ways of opening it. Native web content
yields to the popover and returns in place when it closes.

Developers use this tool through long work sessions under changing ambient light. Appearance settings group six palettes into Classic / Light and Shadow (天光初霁, 素笺留白, 星河未眠) and Color / Between Mountains and Seas (沧海夜航, 绛夜微醺, 翠林听雨). Plain color labels remain beneath each name. The user-approved concept swatches guide the cool morning light, neutral paper, cold gray night, ocean blue, muted wine and forest green palettes. System follows the OS between Light and Dark; explicit palettes ignore OS changes. Small interface previews show each palette's sidebar, canvas and interaction color. Typography remains independent below the palette controls.

The original neutral white and charcoal palettes remain available as two compact swatches to the left of System. They use the same persistence, first-frame bootstrap and independent accent controls without adding cards to the six named palettes.

Accent selection is independent of palette selection and persists across restarts and palette changes. Preset swatches and an inline, downward-expanding color picker accept an opaque HEX color. The picker previews the application while editing; Apply saves, while Cancel, Escape or leaving Appearance restores the saved color. Reset restores the active palette's accent, not the typography. Stored colors retain the user's original HEX; displayed accent text is tone-adjusted to at least 4.5:1 against the palette's three main surfaces, with contrasting foregrounds on solid accent buttons. Transcript links, generic website icons and link-preview open actions share that accent, including visited links; website favicons and external page contents remain unchanged. Success, warning, error, diff and the existing working-line brand gradient remain separate semantic roles. This does not claim contrast compliance for every pre-existing UI element.

The main process resolves palette and accent before the preload/bootstrap paints, and the renderer, terminal and themed tray consume the same palette. Preference validation rejects arbitrary CSS values. Paper references the supplied [StepFun page](https://calm-willow-a44c.page.stepcloud.com/) and [OpenChamber](https://github.com/btriapitsyn/openchamber)'s warm light theme; colored families reference [Oh-DSH's skin tokens](https://github.com/hust-open-atom-club/oh-dsh/blob/main/plugins/skins/src/skins.ts). Transparent tint blends use sRGB to preserve hue in the current Chromium renderer.

Use neutral white and charcoal surfaces, a restrained rose primary for active commands, and green/amber/red status colors. System sans-serif, monospace for code, zero letter spacing, 13-15px controls and body text. Sidebar and conversation dimensions follow the layout refinement below. Collapse navigation on narrow windows. Controls use Lucide icons, labels and tooltips. No nested cards or decorative gradients.

Disclosure indicators use the custom SVG in `Desktop/src/DisclosureChevron.tsx`: a fixed 14px canvas, 1.5px rounded stroke and theme-inherited color. Use this asset for new expand/dropdown controls rather than text glyphs or solid triangles. Direction changes should rotate the same geometry, not substitute another icon. Native selects can retain their native menu while replacing the closed control's indicator.

The diff inspector's source and base pickers use `AppMenu` radio items and `DisclosureChevron` triggers. Keep Branch selectable outside Git; explain the unavailable comparison inside the panel rather than disabling the option or forcing Last turn.

Show branch and worktree choices in the composer context row only for new project drafts. In existing sessions, keep the row free of Git labels and use the Git workbench to inspect or switch branches. Quotes, the queue and live status take priority when space is limited. Opening the Git workbench does not switch branches. Show the branch and changed file count before repository details; disclose full paths, HEAD and upstream on demand.

The draft workspace menu distinguishes the project directory, an existing linked checkout, and a new isolated worktree. Existing checkouts retain their files and branch; managed tasks reopen through their original conversation. A new worktree starts from HEAD or an explicitly selected local branch revision on first send. Selecting a target never checks out a branch in the project directory.

Context, Changes and Conversation navigation share the `right-panel-header` visual primitive: 52px height, 20px left/12px right padding, 13px semibold title and 26px close/action buttons. Navigation follows Context's 344px full-height neutral inspector surface and divided, unframed rows; code diffs retain their wider reading surface. Wide layouts consume the existing right gutter before reserving space. Narrow inspectors are nonmodal, leaving visible transcript and composer controls interactive. Navigation retains cubic enter/exit, its right-rail anchor, trackless scrolling and original per-turn timestamps. Summary retains its separate hanging-board treatment.

Conversation navigation lists the newest saved turn first, retaining the original chronological numbers. The transcript and ruler remain oldest-first. Compaction only changes the model's working context, shown in the Context panel; the transcript and navigation follow the saved history of the active branch instead.

Long transcripts keep lightweight, chronological message anchors. Message content
mounts around the viewport, including in saved-reading and search previews.
The current tail and explicit restore, search, navigation, focus and selection
targets remain available. Replacing offscreen content with its measured space
does not discard messages, change copied prose or change the model's context.

Inspection-oriented right panels share a header expand/restore control. Context and Changes expand leftward across the main view while retaining the window bar, sidebar and right rail; this is not native window fullscreen. Both directions use 260ms cubic width transitions, disabled during native window resizing and under reduced motion. Expansion preserves the mounted content, filters, disclosures and reading position where the resized scroll range permits. Context uses a centered, bounded reading surface and two-column statistics when space permits. Covered conversation controls are inert. Escape first restores the inspector and returns focus to its expand control; closing or switching tools clears expansion. Future inspection tools should reuse this convention. Conversation navigation deliberately has no expand control, and its row backgrounds and pointer targets span the full panel width with padding inside each row. Summary remains outside this convention.

Reference: https://github.com/openchamber/openchamber (MIT), README chat screenshot and workspace organization. No OpenChamber branding or runtime copied.

Layout refinement: sidebar 244px (224px compact, 260px wide), matched 62px navigation/header rhythm. Workspace and session groups form a continuous navigation stack. Transcript and composer share a 920px outer column with identical 32px gutters (1000px/36px on wide windows). User messages are right-aligned and content-sized; assistant output uses the reading column. The main conversation editor starts at 58px and grows with the draft up to 36% of the window height, capped at 320px, then scrolls internally. Compact composers retain their own limits. Runtime connection status appears only in the sidebar. Asset redesign is intentionally deferred.

For a fresh local text or image send while following the conversation tail,
glide from the editor and individual draft thumbnails to the admitted message
over 285ms. Horizontal travel leads the rise; neither axis rebounds. Contract
only the text surface, never its glyphs. With both images and text, let images
lead the text by 34ms. Only inert paint copies leave the scroll viewport;
the final row keeps its height and the working indicator stays in place.
Queued, rich, oversized, clipped or delayed arrivals keep the short in-place
transition. History does not replay sends. New input, manual scrolling, resize
or navigation ends the glide; reduced motion skips both transitions.

Display structured user images above the text; image-only messages have no
empty bubble. Fit one image without cropping, upscaling or exceeding a 340px
long edge. Multiple images use 88px square thumbnails with 8px gaps. Wrap to
the available conversation width, keeping the original order and right
alignment. Every image remains visible, including all nine in a nine-image
send, with no overflow count. Each image keeps its own preview and keyboard
focus target. Saved images use the existing history reader and the same layout.
Transcript auto-follow yields immediately to upward wheel/touch gestures,
backward scroll keys, scroll-handle manipulation and turn navigation. Reading
does not resume merely because the transcript is less than 100 pixels from its
end, including single-turn histories with a shorter total scroll range.
Downward scrolling to the actual bottom or the explicit return-to-bottom action
resumes following. The explicit action also follows output arriving during its
smooth transition. Normal disclosure reflows retain automatic following when
the reader has not paused it, and nested tool-output scrolling stays native.

SSH projects share the pinned and ordinary sections and the same reorder gestures
as local projects. Keep the globe, host label and connection status visible at
rest. Group project actions separately from host actions in the context menu.
Aliases, positions, disclosure and visibility are local to each host/project
pair. Removing a row never deletes a remote directory or disconnects the host;
restore it from the Projects add menu. Confirm host-wide disconnects.

Sidebar session lists start with five rows per independent, pinned or ordinary
group. Show more reveals up to ten additional hidden rows without scrolling to
the end. Show less restores the initial limit. Keep selected, running and
approval-waiting sessions visible in their sorted positions beyond the limit,
without reopening explicitly closed groups. Search and label filters bypass
these limits without changing them.

## Conversation Presentation

User and assistant messages do not show role headings. User message copy/edit controls and the timestamp appear below the bubble on hover or keyboard focus, reserving their layout space. The latest editable user message opens its editor in place, with one focus outline around the shell, a quiet Cancel and the shared composer send arrow. Opening and cancelling leave history unchanged; sending retries the edited message with its original images in the same conversation. Existing drafts are not overwritten.

Responses group consecutive assistant and tool messages until the next user message for a shared footer. All assistant narration remains in source order. Simple may fold explicitly identified process narration after confirmed settlement; no last-message heuristic extracts a final answer. Visible tool summaries describe the action in the client language instead of exposing raw tool names and commands. Known built-ins and aliases have localized action labels; unknown tools retain their names without invented descriptions. Running summaries have an oblique label and a left-to-right shimmer; only a tool's final result stops that animation and smoothly restores upright text. Failed summaries are upright and red; missing results are explicitly distinguished from success. Reduced-motion disables shimmer and transition effects. Raw names, targets, inputs, outputs and completion status stay in the individual expanded details, with results matched by tool-call ID rather than completion order. Thinking and tool visibility and disclosure defaults follow Interface Complexity settings, including while streaming; later prose, completion and interruption do not override a manual disclosure choice. The footer has Copy and Branch from here, enabled only for the latest saved assistant reply while its session is idle, with the actual message timestamp shown on hover/focus. Copy includes all response prose, excluding thinking and tool payloads. No per-response model policy or invented duration is implemented.

## Mathematical Notation

Conversation text and thinking blocks render `$...$` inline math and `$$...$$` display math using remark-math and KaTeX. Same-line double-dollar expressions also use display layout. KaTeX CSS and fonts ship locally for offline use. Display formulas center within the reading column; oversized formulas start at the left and scroll horizontally without expanding the conversation width. Inline code and fenced code remain source, including fences labeled `math`.

Unclosed streaming display formulas remain source until their closing fence arrives. Invalid formulas retain readable source without breaking surrounding Markdown. Single-dollar price pairs such as `$20 and $30` remain text; ambiguous dollar signs can be escaped as `\$`. Formula inputs and macro expansion are bounded, and trusted HTML, external image and link commands are disabled. This is mathematical notation rendering, not full LaTeX document compilation.

## Conversation Diagrams And Images

Main conversation prose renders closed Mermaid fences in place with a theme-aware
diagram, source toggle, source copy and the shared zoomable image preview. Open
fences remain ordinary code. Invalid, unsupported or oversized diagrams keep
their code and show a short local explanation only after rendering fails.
For syntax failures, show the first reported line counted from the start of
the fenced source if it can be mapped reliably, and highlight that source line.
Add a short repair hint only for a recognized cause. Leave the source untouched
and omit raw parser output.
The renderer is bundled, loaded on demand and does not activate diagram links.
Copying the reply preserves the original Markdown.

Explicitly labelled, closed `svg` fences use the same inline controls, image
viewer and quote flow. Preserve authored colors and keep the original source
for copying and quoting. Only preview self-contained, passive SVG as an image,
never as page markup. Check it before preview and again on native export.
Unsupported or invalid SVG stays as code. Raw HTML, XML fences and file
references do not opt into this behavior.

Inline diagrams are unframed and transparent. Portrait figures center within
their reading column with the compact controls directly above them. Other
diagrams align with the start of the prose; source view follows the ordinary
code block alignment. Wide diagrams stay within the reading column at every
window size; no diagram upscales to fill it. Keep tall diagrams readable while
scrolling the transcript instead of fitting the whole figure into one screen.
Inline portrait height is bounded by 140% of the window height and 1280px.
Default flowchart steps use a small corner radius and a quiet neutral outline
without shadows. Default decision nodes lay out as compact horizontal rounded
rectangles with a thin dashed outline in the active theme's resolved accent
and a lightly tinted fill. Rounded edge labels keep a neutral, opaque background
and a stronger weight so connectors do not compete with branch text. Explicit
decision shapes and styles retain their authored appearance.
Clicking or keyboard-activating the diagram itself opens the same preview as
its header action.
The diagram preview opens fitted without upscaling, preserving the existing
cursor-centered wheel zoom, drag and keyboard focus return. Actual size (100%)
starts from the left for horizontal overflow and from the top for vertical
overflow, centering on any axis that fits. Fit and Actual size respond to
window changes until the user zooms or pans.
Tab can focus the diagram viewport, where arrow keys pan toward the requested
edge. Mouse and keyboard panning stop at the image edges and keep axes that
fit centered. Zoom and resize respect the same bounds, preserving the cursor
anchor when possible. The focus indicator stays visible around the viewport;
ordinary image previews keep their existing interaction.
The preview toolbar offers PNG clipboard copy and explicit SVG export through
the native save dialog. Preview and exports use an opaque background to
preserve contrast outside the transcript. The export accepts only passive,
self-contained SVG content. Neither action changes the conversation or
uploads the diagram.

The inline diagram, its source view, failure fallback and enlarged preview
offer Quote this diagram. Add the original fenced source to the existing
session-owned quote draft, never the rendered bitmap or SVG. A failed render
also carries the client's bounded failure type and any verified source line and
repair hint, separate from user annotation. The draft and sent quote show the
same diagnostic as the inline failure.
Return focus to the composer without sending, replacing text or clearing
attachments. Quoting from the preview closes it; ordinary dismissal still
returns to the trigger. The quote preview can reveal the exact diagram when
its source still matches. Repeated clicks on the same diagram do not add
duplicates.

Markdown images in that prose render in place and use the existing attachment
preview and image actions. In addition to structured image attachments, explicit
Markdown references to static PNG, JPEG or WebP in the selected conversation's
workspace load near the viewport through a bounded main-process read. Missing,
out-of-scope and unsupported images retain their alternative text. External
images never trigger a request from the transcript. Ordinary file links, quotes,
thinking and tool results keep their existing behavior.

## Composer Attachments

The dictation status shares the fixed composer context row with live changes.
It opens and collapses with a short cubic width and opacity transition. On
dismissal, recording stops immediately; the last visible status exits inert
while the live changes chip returns smoothly to its standalone position.
Reduced motion removes the status immediately.

Activating Finish Dictation returns focus to the composer editor. Sending
stays blocked until the final transcription completes; a fresh Enter then
uses the normal composer action. Finishing never sends the draft by itself.

### Pending Sends

During a running turn, sending queues an editable Desktop-owned draft. New composer content continues queueing; Enter with an empty composer and no quotes or attachments steers the oldest undelivered draft. The main process selects that item atomically, rather than depending on a possibly stale renderer list. Per-item controls can explicitly steer a different draft. Shift+Enter, IME confirmation and held Enter do not steer. Steering is upstream boundary delivery, not forced interruption.

Activating Send or Queue from the focused composer action button returns focus to the editor before the button can become Stop. Stop remains keyboard-accessible when explicitly focused.

The 30px queue trigger shares the existing composer context row with quotes, live changes and return-to-bottom. A 200ms hover or click reveals an upward anchored list. Long messages open a scrollable full view and inline editor in that same surface. Edit preserves quote and attachment payloads without replacing the composer draft. Enter/exit, internal view changes and live-diff relocation use cubic motion with reduced-motion support. Closing the last queue item returns the diff to its centered position; remaining items retain the shifted layout.

Queues are worker-scoped and held in memory in the main process, not in the model history until delivery. Completion drains FIFO; failures or stopping pause undelivered drafts. Renderer reload and conversation switching retain queues, but application exit does not persist them.

Steering immediately moves the selected draft out of the queue chip into a right-aligned transcript receipt below the ongoing response and its working indicator. The receipt preserves the normal user-message/quote presentation and adds a small pulsing "Sent / Awaiting agent" status. RPC acknowledgement alone does not remove it: the matching upstream user-message event replaces it with authoritative history, after which subsequent agent output follows that user message. Receipts survive renderer reload and session switching without inventing model history. Stopping or disconnecting displays a static waiting/unconfirmed status rather than claiming delivery. While the queue docks the live-diff trigger at the right, its popover right-aligns with that trigger and opens leftward into the main view; the centered mode remains centered. Open popovers follow the trigger through its cubic relocation.

The composer accepts file selection, pasted images and file drops. Dropping files over the active conversation transcript highlights the composer as the destination and adds them to the current draft without sending. PNG/JPEG/WebP images are inline model inputs; other regular files are explicit local path references for runtime tools, not natively parsed document inputs. The ten attachment slots are shared by images and files. Limits are 10 MiB per image, 20 MiB for all images in a message, and 50 MiB per other file. File paths remain behind opaque IDs in the main process.

If a plain-text paste would exceed the prompt limit after replacing the
selection and serializing existing quotes, stage just that paste as a UTF-8
text attachment (up to 1 MiB). Do not insert it into the editor, replace the
selection or send automatically. Reuse the existing attachment strip, remove
action and read-only File Preview, including Copy. The file stays with the
original composer across navigation. While saving, prevent that composer from
sending or steering; Stop remains independent. On failure retain the original
in the originating window for explicit copy (or save for larger text), retry or
discard. An unresolved paste keeps its draft available across conversation
switches in that window, even when the composer is otherwise empty. It does not
copy the original to another window or save it separately. Do not send partial
content or expand runtime file permissions. Pasted text previews are scoped to
their conversation, and a delivered attachment remains available from history.

The `desktop_session_attachments` tool lets the main Agent list or export user images from its own conversation's saved active branch, including inputs before compaction. Both `{}` and `{"operation":"export"}` export the latest image-bearing user message. A read-only `list` ignores `messageId` and `imageIndex` and returns metadata only. Explicit selection requires `export` with a stable message ID or one-based image index or both; invalid selections never fall back to the latest group. Export preserves the received bytes and order and returns only temporary paths and metadata. Hidden inputs, assistant images, tool screenshots, and other branches or conversations are excluded. A bounded Desktop-owned cache reuses paths for repeated exports and clears the files on worker disconnect or app quit. Normal file tool and output permissions still apply.

Composer thumbnails and transcript images share an anchored image preview: cubic expansion from the thumbnail and return on close, drag panning, cursor-centered wheel zoom with or without Ctrl or Command, keyboard focus return and reduced-motion support. Wheel zoom is limited to the preview image area. Obvious preview controls and hover-only removal buttons have no tooltip. Image context menus follow the client language: Copy/Save As in the preview and composer; Add to chat/Copy image/Open in Explorer/Download a copy in the transcript. Explorer uses a reusable desktop-owned image cache under userData `cache/image-previews/`, with one replaceable file per image format, separate from configuration and runtime data. The cache is rebuildable, not a permanent image archive; explicit save actions use a native save dialog.

## Window Lifecycle

Settings > General > Notifications and sound has independent approval banners
(default on), completion banners (default off) and completion sound (default off).
Native banners are silent and use generic localized text without commands,
paths or conversation content. Only live pending requests and authoritative
successful task completions qualify. A session already selected in a focused,
visible main or MiniChat window stays quiet. Clicking restores main and opens
the source conversation; it never approves a request. Foreground activation,
resolved requests, disabled options and new work withdraw obsolete banners.
Windows Do Not Disturb remains an operating-system choice and is not bypassed.
The behavior and verification boundary are documented in `docs/NOTIFICATIONS.md`.

The macOS Dock shows a numeric badge for conversations with an unread successful
completion, independently of banners and sound. A selected conversation can still
count when its window is unfocused or minimized. Viewing that conversation in
focused main or MiniChat, archiving it, or starting its next turn clears its count.
The Dock shows at most `9+`; unread state is session-scoped and lasts only until
application exit. Windows has no taskbar badge until the system can render it
natively for this application. Do not draw a fallback, add a duplicate in-app
badge, or change the tray icon.

Closing the main window hides it to the Windows tray without stopping Agent tasks, queued messages, terminal processes or browser tabs. The tray uses the product icon and supplies Open and Quit in the selected language. Clicking it or launching another instance restores the existing window. File > Quit application and tray Quit perform the existing confirmed shutdown and wait for runtime/terminal cleanup; cancellation keeps the application available. A failed tray creation falls back to the explicit shutdown path instead of hiding an unreachable window. Windows session end does not request interactive task confirmation.

The tray's right-click menu is an application-rendered, transparent utility window, not a Windows native context menu. It reuses AppMenu styling and theme variables with cubic enter/exit, reduced-motion support, keyboard navigation and Escape/blur dismissal. Placement uses Electron's device-independent screen work area to remain within the selected monitor. It never appears in the taskbar. A sandboxed, sender-validated dedicated preload exposes only menu state and Open/Quit/Dismiss, not the main Desktop bridge.

Explicit Quit opens an application-themed modal when scheduled tasks, running
tasks, active Goals or session transitions need review. It names each reason
before explaining the consequence. Cron alone is not called a running task.
Temporary jobs are lost on exit; durable records remain without promising
automatic resumption. Unknown Cron state is disclosed rather than counted as
zero, and shared durable records are counted once per project and job identity.
Cancel quit is the default focus; explicit Quit never offers hide-to-tray.
The main process owns a versioned confirmation request, rechecks reasons before
acceptance and retains it across renderer reloads. The modal contains keyboard
focus, blocks embedded browser views and respects reduced motion. Ordinary
window close still hides to tray; Windows session end does not await a decision.
Only a crashed renderer falls back to a native warning, using the same reasons
and cancel-first decision so an unavailable UI cannot trap explicit Quit.

## Embedded Terminal

The right rail provides a user-operated Windows terminal using xterm.js and a real PowerShell PTY. It is separate from Agent shell tools, messages, approvals and credentials. Terminal output is not sent to the model. The shell runs with ordinary current-user filesystem permissions, without PowerShell profiles, persisted personal command history or history predictions. Its inherited environment uses an explicit case-insensitive allowlist of system paths, user directories, locale and terminal settings; unrecognized variables, including credential forms, are not inherited. This is environment isolation, not a filesystem sandbox or a restriction on credentials the user explicitly supplies to the shell.

Terminal tabs belong to their initial working directory. Conversations in the same project share those tabs; independent conversations have distinct directories. Changing the shell's directory does not reassign a tab. Collapsing the panel or switching conversations leaves commands running. Explicit tab close and application exit terminate the terminal process tree and wait for host exit confirmation. Failed termination retains the tab and ownership for a retry rather than reporting successful closure; application exit is blocked with an error when terminals cannot be stopped. Exited tabs keep their output until closed; closing the last tab does not create another automatically. Tabs and processes do not persist across application restarts.

The terminal uses the shared right-panel header, main-view fullscreen/restore, cubic enter/exit transitions and a trackless scrollbar. Clipboard actions cross the preload bridge. Ctrl+C copies a selection, otherwise interrupts the shell; Ctrl+Shift+C/V and Ctrl+V use explicit clipboard actions. Escape inside terminal input is reserved for the shell. Terminal-generated clipboard writes and hyperlink activation are disabled.

## Embedded Browser

The right rail includes a user-operated browser that can also display local previews opened by the Agent.
Each conversation owns its tabs and selected tab, even when several conversations
use the same working directory. Popups stay with their source tab's conversation
and do not replace the selection in another conversation. Switching away or
collapsing the panel hides its native page without reloading it. Closing a tab
selects a neighbor in that conversation; the last tab can be closed without
creating another. A proposal keeps its browser tabs when parked and transfers the
same pages and browser panel choice to its new conversation on first creation.

A sandboxed WebContentsView owns each tab; no Desktop preload, Node access or IPC bridge is injected into web pages. Ordinary tabs use the persistent My browser profile unless explicitly opened in the separate Agent profile. Conversation ownership organizes tabs, not website identity. Tabs and their selection are app-lifetime only; explicit tab close, conversation deletion and application shutdown close their WebContents.

The browser uses the shared right-panel header, cubic transitions, bounded narrow-window overlay and main-view fullscreen/restore. Native page bounds follow the animated viewport, and the page is hidden while renderer settings, approvals, image previews, context menus, titlebar menus or the narrow sidebar are in front. Its own toolbar supplies URL entry, back/forward, reload/stop, native popup links as new tabs, explicit system-browser opening and zoom. Twelve tabs are allowed globally. HTTP, HTTPS and the internal blank tab are supported; local files, executable URL schemes and URL credentials are rejected. Local development previews use a localhost HTTP server. Downloads use the native save dialog; camera, microphone and other requested website permissions are denied. Website appearance is not rewritten to match the Desktop theme.

Each tab reserves a fixed icon slot for the website favicon, with a globe fallback. The slot is also the drag grip when multiple tabs are open. Horizontal reordering uses the shared drag motion and edge scrolling; Alt+Left/Right on a focused tab moves it without selecting it. Dragging or reordering never reloads the page, changes the selected tab, or moves a tab to another conversation.

The Desktop Agent tool `desktop_open_preview` opens an explicit loopback HTTP URL in the calling conversation, reusing the same URL when already open there. A background conversation remembers the opened panel without taking focus or replacing the visible conversation's panel. Newly opened preview pages cannot navigate the top-level tab or create popups outside the preview origin unless the user explicitly takes the tab elsewhere; web resource loading remains subject to the usual browser rules. The tool acknowledges a tab and its current load state, not successful rendering or verification. It adds no Playwright runtime dependency, MCP registration, remote debugging endpoint or page automation.

In a local interactive Desktop turn, all permission tiers can display an isolated loopback HTTP preview and inspect it without confirmation. Anonymous public HTTPS browsing, including following a direct same-site URL, also needs no confirmation. Starting `desktop_playwright` grants no input authority. Ask and Approve for Me confirm the first interaction (including local navigation) per connection; Full Access can interact directly. An Agent profile remains view-only under its own site authorization. A user stop or takeover prevents another automatic opening or connection in that turn. Automatic recovery continues the same turn, including its browser choice, connection, decisions and panel visibility.

`desktop_playwright` is the default route for Agent verification of local frontends in Desktop. Starting a loopback HTTP test controls a single preview in an in-memory browser partition, separate from manually opened pages. Test forms use synthetic data. The first successful local test connection per turn selects the preview and opens Browser via the existing cubic transition, only in its owning conversation. For a background owner it remembers that panel without switching conversations or taking focus. Closing the panel does not stop testing; subsequent connections and the legacy Show operation do not reopen it in that turn. A connected tab uses the theme accent for its title, separate from the selection underline. While a Playwright operation is in flight, the shared gradient MatrixPulse replaces the globe within the same 12px footprint. Reduced motion retains a static icon. The selected preview exposes a labeled stop button and connection/activity status. Stopping or settling the turn releases the debugger and restores normal chrome and background throttling without reloading the page. During a local test connection, hidden preview pages can animate and temporarily render at their last panel size or at 800 by 600 before first display; visible pages follow existing layout. The packaged Playwright helper does not expose a debugging port, open another browser window, or fall back to foreground input. The separate system-browser action remains an explicit user choice and does not grant control.

Browser and Terminal offer Standard, Wide and Fullscreen widths through native header menus. Standard retains the existing width; Wide uses approximately 60% of the available main view while leaving at least 480 pixels for the conversation when docked. Narrow overlays converge Standard and Wide rather than squeezing the conversation further. Fullscreen/restore retains the previous non-fullscreen width. Their selection survives panel and conversation switches within the renderer lifetime, but is not persisted across relaunch/reload. Width changes use the existing cubic animation, with the native page following the measured viewport. The compact trigger includes its layout icon, label and shared DisclosureChevron in one hit area. Chinese uses an 84-pixel trigger; English retains 126 pixels for its longer labels. An Electron native menu opens above the WebContentsView without hiding or reloading the page.

Public HTTPS browsing leaves the panel and its current selection alone when another tab is already selected. The new tab remains in the owning conversation and uses the same activity state and Stop control. The default is anonymous; a configured Agent profile opens in view-only mode. The toolbar's Share with Agent button explicitly grants the selected existing page. Show the pending mode and a cancel action until the Agent connects; then use the existing tab accent, activity icon and Stop control. Do not switch the selected tab or open the panel when connecting to an existing page.

In Full Access, explicitly sharing offers control and the footer shows that the tab is kept shared and can be interacted with. Retain the idle share status and cancel action between turns, without displaying the connected treatment. Other permission tiers share for the next turn only, in view-only mode. Raising the permission tier does not change an existing grant.

While connected, the Agent's tab uses the shared full [TaskProgressFill](Desktop/src/TaskProgressFill.tsx) in the existing two-pixel underline slot. The flowing line stays between tool calls, follows the connection when the Agent changes tabs, and disappears on disconnect or turn end. It indicates ownership during the turn, not a percentage or successful completion. Only an in-flight operation replaces the favicon with MatrixPulse. Manual selection stays independent: an ordinary selected tab keeps its accent underline even if the Agent works in a different tab. Reduced motion keeps a static gradient; forced colors use a solid system highlight.

Built-in browser settings use disclosure rows for the two profiles, with no prefilled websites. For a visited site, show the recorded host and its favicon and reopen the recorded origin, not a synthesized parent domain. Mark unvisited cookie scopes as site data only and omit their Open action. Clear requires confirmation and identifies the site's data scope when it differs from the displayed host. Presets are edited inline; their default Anonymous row is fixed. Show the profile name in the Browser footer for Agent-profile tabs. Authorization, network and storage behavior are recorded in [the browser automation plan](docs/BROWSER_AUTOMATION_PLAN.md).

## File Preview and Opening

Web references open in the built-in browser by default; their hover preview retains an explicit external-browser action. Artifact references and delivery cards share the same opening path. HTML opens as an isolated local browser preview; Markdown opens rendered and can switch to source, while supported text/code files open read-only with syntax highlighting, wrapping, copy and refresh controls.

SVG, PNG, JPEG, WebP and GIF open as passive images on a theme-aware transparency grid. Images fit within the available panel without upscaling; the toolbar can show actual size with scrolling. SVG retains a source mode using the Markdown preview's view switch. SVG is loaded only as an image, not mounted as DOM or opened as a document, so imported resources and scripts are not executed by the image preview. Invalid images show an inline error without leaving the panel. The preview chooser filters for supported in-app formats and never launches a system application.

PDF opens as a read-only, paged canvas with previous/next controls, a page number field and a fit-width/actual-size toggle. Rendering uses bundled assets and does not activate links, scripts, forms or annotations. Encrypted files and files too large to preview remain available through the explicit system opener. CSV and TSV open in a read-only grid with sticky column headings, optional first-row headers, paging and a source toggle. Cell values remain text, including leading zeros and formulas. The grid reports when its bounded preview omits records or columns.

DOCX opens as a read-only flow of main-document text, headings, tables and supported embedded images. It does not reproduce original pagination or full Word styling. Linked media is not fetched and hyperlinks display as text. Corrupt or oversized documents retain explicit external opening; legacy `.doc` is external only.

Local MP3, WAV, OGG, FLAC, MP4, WebM and MOV files open paused in the file panel using native playback controls. Playback uses an opaque file grant and bounded range reads. Switching files or closing the panel stops playback. Unsupported codecs and corrupt files stay in the panel with an inline error; external opening remains an explicit choice.

The record label uses validated artwork embedded in the selected audio file or a neutral, unbranded pressing. Never substitute a product logo, search neighboring files or fetch artwork from the network.

File Preview is an independent right-rail tool with an empty state and a native Windows file chooser. It offers Standard, Wide and Fullscreen through an application-styled anchored menu. The last Standard/Wide preference survives relaunch; fullscreen restores that underlying preference. Narrow overlays retain a bounded width. Its width, fullscreen/restore and enter/exit use the existing cubic right-panel transitions. Opening a file does not attach its contents to the conversation or give the model access to it. Renderer requests carry a workspace-scoped reference or opaque file permission, never unrestricted filesystem reads.

The split opening control uses the shared DisclosureChevron and an application-rendered anchored menu, not a Windows popup. Choices include the internal destination, system default application, recommended Windows applications registered for the extension, and the native other-application picker. Selecting a destination opens once; the main half displays the selected application's icon/name and opens it again when clicked. Successful explicit choices are stored by file extension in Desktop preferences and restored across panels, conversations and relaunch. Labels and icons are read from current associations rather than persisted images; an unavailable application falls back to the internal destination. The other-application picker remains a one-time command because Windows does not return the chosen handler identity. No system file association is changed. Executables and shell/script execution types remain excluded from external opening.

Both application menus have matching light/dark surfaces, trackless scrolling, bounded anchor placement, cubic entrance/exit, keyboard navigation, Escape/outside-click dismissal and reduced-motion behavior.

Local HTML uses an ephemeral, credential-free browser partition and a loopback server with unpredictable page URLs. Only the selected HTML and its bounded, declared same-directory asset graph are served, including CSS and literal module dependencies. Root-relative declared assets are rewritten into the page's capability URL; source files are unchanged. Sensitive paths, arbitrary neighboring files, downloads, external network requests, permissions and Node/IPC access are blocked. This is a constrained offline artifact preview, not a general local web server: pages depending on remote APIs/CDNs should be explicitly opened in a system application instead.

## Subagent Models

Settings > General uses an unframed row per built-in Step Code role with
provider-qualified model selection, an optional thinking-level override and
an explicit per-row save. Inherit is the default; an unavailable saved value
remains visible until repaired or cleared. Keep focus and report save failures
in place. Saves apply to new ordinary delegations, without switching or
restarting the parent or changing Workflow or already-started children.
Subagent details distinguish confirmed runtime model and source from unverified
legacy records. An invalid explicit role selection must fail before sending the
child prompt, without silently substituting another model.

Settings > Subagents is a role catalog grouped by ownership, not an execution
surface. Personal roles can be created, edited, duplicated and deleted. Built-in
and local-file definitions are inspectable and can be duplicated without
carrying over their tools or model. Show the stable invocation ID and source.
Use a grouped list and one detail inspector; narrow settings show the list or the
detail, with a return action that restores focus. The detail shows identity, duty,
model settings, and role definition in that order. Built-in model and effort use
the shared selects and an inline save; older runtimes retain those controls in
General. Both pickers use the same available catalog and keep models selectable
without a manual effort. A model-only choice uses the child's defaults, not
the parent's effort. Personal roles keep their model-only definition and show editable fields only
after Edit. Switching roles keeps drafts; cancel requires an explicit discard
for changed drafts, and failed writes retain them. Local-file definitions stay
read-only in Settings. Confirm deletion in a modal.

Personal roles have an editable display name and a stable invocation ID. Legacy
definitions without a display name retain their existing slug; old records
without a name snapshot fall back to their recorded ID. New roles suggest an
English ID or generate one for non-English names; saving fixes it. Warn about
known name collisions and resolve ambiguous names before delegation. Conversation
and background views show the recorded name, not a later rename. Older runtimes
keep role editing but clearly report that display-name mapping is unavailable.

Installed plugin roles appear as read-only catalog entries with their source,
stable ID, effective name and aliases. Distinguish names supplied by the plugin
from host compatibility names. Copying a role into a personal role carries no
tool grants or model selection. A current-session revoke action targets only the
selected role and session; it requires confirmation and reports failures in
place. Capability availability follows the staged runtime, not the renderer.

## Interface Complexity

Interface complexity is a dedicated Settings category, separate from typography.
Simple, Standard and Detailed are presentation presets, not permission or model
capability tiers. Simple leaves live narration in order and groups consecutive
thinking and ordinary tools, including failed calls, into one process row.
The same disclosure shows the current action while running. Ordinary tool
failures remain visible in the expanded details without an outer failure badge.
After authoritative successful settlement, one elapsed-time control folds
tool-use narration and process groups in place and displays only the duration.
Expanding restores their ordering and alignment. Final prose,
approvals, unresolved tools, dedicated interactions and deliveries remain
visible. Interrupted rounds and history without a reliable
completion record are never automatically folded. This changes presentation
only; copy, saved history, artifacts and runtime controls are unchanged.
Standard folds consecutive thinking and ordinary tools into one process row
between prose segments. Its live row shows the current tool or latest thinking
preview; its settled row summarizes the actual tools, with all original records
available inside.
Detailed keeps thinking on separate rows and groups adjacent ordinary tools.
All presets fold tool details and enable the performance strip. Custom can
disable the strip, show individual tool rows or expand thinking while it streams.
Thinking expansion and grouping options are inactive while process rows are hidden.
Missing preferences and explicit reset use Simple. Existing saved selections
are preserved. Settings are stored in the Desktop profile, not browser
localStorage or the personal Step Code profile.

Main conversations and saved-reading previews use the same presentation.
Manual disclosure choices survive subsequent streaming/snapshot updates.
Choosing any preset (including the active one), resetting or changing a custom
option reapplies the current defaults to ordinary records. Manual disclosures
for imported tools and their groups do not reset. Prose and runtime state are
not remounted for a preset change.
Ordinary tool groups never cross thinking boundaries; compact process groups
can contain both thinking and tools. Neither crosses prose, image or turn
boundaries. Approval, missing-result, Subagent, Workflow, Plan, structured
questions and peer-delivery records remain separate. Errors remain separate
except for ordinary tool failures in Simple. Group
summaries count actual operations without model-generated narration or inferred
validation success. Partial tool output remains pending until the final event.
Adjacent imported calls with matching saved results use a separate, neutral
Historical tools disclosure in all presets and Custom, independent of ordinary
tool grouping or expansion defaults. It is initially closed. It never joins
live groups, crosses the original boundaries or implies a successful outcome.
Prose, failures, missing records and dedicated interactions stay separate.
Imported tool group contents unmount after closing. Very large tool and compact
process groups mount a bounded page of records on expansion, preserving
individual outcomes, original order and manual disclosures.
Expanding a group retains its trigger. Expanded multi-record tool and process
groups add a secondary, theme-accented Collapse process action at the end. The
action closes only that group with the same cubic motion as the header and
returns keyboard focus to the header. Keep the following prose in place when
visible, otherwise keep the header in view. Explicit scrolling takes priority,
and reduced motion applies the same position correction without animation.
Dedicated right-panel inspectors retain their existing detailed view.
Single-line thinking previews use the latest nonempty paragraph's first line
while live and the first paragraph's first line when settled. Markdown emphasis
markers are omitted only from previews. Automatic completion folding never
prevents readers from manually reopening a settled thought.
Thinking and tool rows share the same live/settled label component and shimmer.
Thinking uses a 14-pixel Brain icon before its label, preserves elapsed time,
and places the existing designed disclosure SVG after its preview. Running
labels animate independently, so a live process group never reanimates its
already-settled children. Reduced motion disables both shimmer and disclosure
transitions.

# Summary Task Progress Motion

Unfinished task progress uses the established yellow-to-purple palette with a
flowing highlight. Completing the checklist is not the same as finishing the
round: keep the full bar flowing during the final response. A matching live
round-completed event starts the bar impact, cubic-out right-to-left green sweep
and small square dust, alongside the completion sound when explicitly enabled.
Keep task-row completion and folding motion unchanged. Restored or reopened
panels show settled state without replay; hidden panels do not gate sound.
Reduced motion settles directly without impact or particles.

Completed tasks from earlier visible user, Goal or fired Cron turns move into a
collapsed history entry below the Task plan heading and above current work.
Unfinished and failed active-plan tasks carry across turns; only current work
contributes to the counter and progress bar. A partially completed active plan
uses "Completed tasks", not "Completed plan". Explicit runtime plan archives
retain their original statuses. Expansion keeps its trigger anchored and uses
the shared cubic disclosure. Task timestamps, with successful structured tool
results as a legacy fallback, reconstruct the same projection after reopening
or reload; canonical runtime records are never cleared or rewritten.

# Product Icon

For named third-party agents, use the verified official product mark across
pairing, connection management and conversations. Reuse one shared mapping,
record the source and preserve required notices. If an official asset cannot
be verified or used, show the name without a mark, not a placeholder initial
or an imitation. User-selected avatars are cosmetic overrides; neither a logo
nor an avatar authenticates a caller or grants access.

The canonical product icon is `Desktop/public/StepCode.svg`, copied unchanged from the user's StepCode.svg artwork. Use it for all product identity surfaces. `Desktop/scripts/icons.mjs` generates the Windows ICO from this asset during build/dev. Do not replace it with a terminal glyph or the default Electron icon. The sidebar begins with navigation, without a duplicate brand header.
