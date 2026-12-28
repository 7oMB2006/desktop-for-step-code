export const windowsGroups = ['interface', 'sessions', 'runtime'];

// Preserve the serial CI inventory from main 45ff68e; each script runs in one group.
const sharedAcceptanceGroups = {
  interface: [
    'verify-startup.mjs',
    'verify-background-desktop.mjs',
    'verify-first-run.mjs',
    'verify-git-workbench.mjs',
    'verify-github-workspace.mjs',
    'verify-app-updates.mjs',
    'verify-update-installer.mjs',
    'verify-native-update-download.mjs',
    'verify-appearance.mjs',
    'verify-interface-settings.mjs',
    'verify-compaction-settings.mjs',
    'verify-speech.mjs',
    'verify-interface-preferences.mjs',
    'verify-question-tool-layout.mjs',
    'verify-worker-reply-decision.mjs',
    'verify-worker-session.mjs',
    'verify-disclosure-summary.mjs',
    'verify-context-virtualization.mjs',
    'verify-conversation-scroll.mjs',
    'verify-selection-inheritance.mjs',
    'verify-import-performance.mjs',
    'verify-migrated-session-performance.mjs',
    'verify-task-progress.mjs',
    'verify-settings-dialog.mjs',
    'verify-capabilities.mjs',
    'verify-capability-diagnostics.mjs',
    'verify-plugin-center.mjs',
    'verify-plugin-cards-preview.mjs',
    'verify-runtime-startup-status.mjs',
    'verify-plugin-host-settings-ui.mjs',
    'verify-plugin-host-settings-electron.mjs',
    'verify-plugin-host-authorization-electron.mjs',
    'verify-plugin-workspace.mjs',
    'verify-plugin-shell.mjs',
    'verify-plugin-surfaces-electron.mjs',
    'verify-plugin-frontends.mjs',
    'verify-external-connectors.mjs',
    'verify-provider-review.mjs',
    // Both source and package rounds exercise their own built browser assets.
    'verify-web-remote.mjs',
    'verify-plugin-input-mcp.mjs',
    'verify-desktop-tray.mjs',
    'verify-notifications.mjs',
    'verify-hooks-runtime-ui.mjs',
    'verify-hooks-electron.mjs',
    'verify-notice-toast.mjs',
    'verify-composer-menu.mjs',
    'verify-quick-commands.mjs',
    'verify-command-dispatch.mjs',
    'verify-mini-chat-preview.mjs',
    'verify-btw.mjs',
    'verify-workflow-catalog.mjs',
    'verify-workflow-roles.mjs',
    'verify-composer-editing.mjs',
    'verify-terminal-panel.mjs',
    'verify-terminal-scopes.mjs',
    'verify-browser-panel.mjs',
    'verify-agent-preview.mjs',
    'verify-playwright-preview.mjs',
    'verify-message-links.mjs',
    'verify-turn-artifacts.mjs',
    'verify-file-preview.mjs',
    'verify-visual-file-preview.mjs',
    'verify-file-preview-interaction.mjs',
    'verify-sidebar-scrollbar.mjs',
    'verify-sidebar-order.mjs',
    'verify-session-search.mjs',
    'verify-fulltext-search.mjs',
    'verify-archived-sessions.mjs',
    'verify-auth-vault.mjs',
    'verify-account-settings.mjs',
    'verify-step-plan-retirement.mjs',
    'verify-usage-account.mjs',
    'verify-device-storage-electron.mjs',
    'verify-usage-overview-real.mjs',
    'verify-usage-chart-preview.mjs',
    'verify-workbench-layout.mjs',
    'verify-theme-cascade.mjs',
    'verify-account-allowance.mjs',
    'verify-account-balance.mjs',
    'verify-account-routing.mjs',
    'verify-theme-bootstrap.mjs',
    'verify-performance-matrix.mjs',
    'verify-auto-resume.mjs',
    'verify-execution-outcomes.mjs',
  ],
  sessions: [
    'verify-new-session.mjs',
    'verify-launch-modes.mjs',
    'verify-global-instructions.mjs',
    'verify-completion-review.mjs',
    'verify-plan-review.mjs',
    'verify-question-review.mjs',
    'verify-ultracode-restore.mjs',
    'verify-context-maintenance.mjs',
    'verify-clm-cancellation.mjs',
    'verify-hidden-messages.mjs',
    'verify-session-concurrency.mjs',
    'verify-task-workspaces.mjs',
    'verify-draft-worktrees.mjs',
    'verify-session-navigation.mjs',
    'verify-cold-submission-electron.mjs',
    'verify-resident-session-isolation.mjs',
    'verify-worker-package.mjs',
    'verify-feedback-electron.mjs',
    'verify-session-reading.mjs',
    'verify-session-startup.mjs',
    'verify-optional-mcp-loop.mjs',
    'verify-mini-chat-electron.mjs',
    'verify-session-branching.mjs',
    'verify-session-title.mjs',
    'verify-message-order.mjs',
    'verify-send-queue.mjs',
    'verify-model-switch.mjs',
    'verify-cross-session.mjs',
    'verify-project-memory.mjs',
    'verify-resident-project-memory.mjs',
    'verify-session-attachments.mjs',
    'verify-composer-paste-electron.mjs',
    'verify-conversation-media.mjs',
    'verify-session-import.mjs',
    'verify-migration-center.mjs',
    'verify-session-move.mjs',
    'verify-project-source-folders.mjs',
    'verify-import-large-electron.mjs',
  ],
  runtime: [
    'verify-electron.mjs',
    'verify-profile-lifecycle.mjs',
    'verify-hooks-runtime-boundaries.mjs',
    'verify-hooks-runtime-electron.mjs',
    'verify-task-workspace-hooks.mjs',
    'verify-hooks-upgrade-electron.mjs',
    'verify-plugin-update-electron.mjs',
    'verify-local-plugin-sources.mjs',
    'verify-plugin-reload-electron.mjs',
    'verify-cron-v018-upgrade.mjs',
    'verify-cron-transcript-electron.mjs',
    'verify-quit-confirmation-electron.mjs',
    'verify-project-trust.mjs',
    'verify-project-instructions-electron.mjs',
    'verify-permission-approval.mjs',
    'verify-permission-tiers.mjs',
    'verify-conversation-timing.mjs',
    'verify-auto-resume-electron.mjs',
    'verify-performance-runtime.mjs',
    'verify-subagent-status.mjs',
    'verify-subagent-role-models.mjs',
    'verify-subagent-model-picker.mjs',
    'verify-subagent-team-fixture.mjs',
    'verify-workflow.mjs',
    'verify-chain-runtime.mjs',
    'verify-windows-commands.mjs',
    'verify-then-run.mjs',
    'verify-workflow-runtime.mjs',
    'verify-summary-runtime.mjs',
    'verify-task-progress-electron.mjs',
    'verify-usage-worker.mjs',
    'verify-usage-ledger.mjs',
    'verify-usage-overview-runtime.mjs',
    'verify-background-subagents.mjs',
    'verify-background-agent-controls.mjs',
    'verify-remote-access.mjs',
    'verify-background-agent-replies.mjs',
    'verify-background-history-liveness.mjs',
    'verify-btw-electron.mjs',
    'verify-custom-providers.mjs',
    'verify-official-provider-runtime.mjs',
    'verify-web-search.mjs',
    'verify-model-catalog.mjs',
    'verify-network-settings.mjs',
    'verify-provider-proxy.mjs',
    'verify-crash-log.mjs',
    'verify-steppage-registration.mjs',
    'verify-workers-electron.mjs',
    'verify-worker-existing-electron.mjs',
  ],
};

// These isolated Electron checks don't require the interface job's Chromium install.
// Keep the shared ordering intact for macOS.
const windowsSessionMoves = new Set(['verify-first-run.mjs', 'verify-device-storage-electron.mjs',
  'verify-plugin-update-electron.mjs', 'verify-cron-v018-upgrade.mjs']);
export const acceptanceGroups = {
  interface: sharedAcceptanceGroups.interface.filter(script => !windowsSessionMoves.has(script)),
  sessions: [...sharedAcceptanceGroups.sessions,
    ...sharedAcceptanceGroups.interface.filter(script => windowsSessionMoves.has(script)),
    ...sharedAcceptanceGroups.runtime.filter(script => windowsSessionMoves.has(script))],
  runtime: sharedAcceptanceGroups.runtime.filter(script => !windowsSessionMoves.has(script)),
};

// Local-only checks are explicitly registered rather than silently skipped.
// A new verify-*.mjs must be explicitly assigned; never silently default to local-only.
export const localOnly = [
  // Requires separately staged Linux WSL runtime and ssh2 fixture paths.
  // SSH protocol/state tests run in the standard protocol inventory.
  'verify-ssh-workspace.mjs',
  // Browser-only checks of the narrow recovery surface with a simulated preload.
  'verify-startup-recovery-surface.mjs',
  // Menu state/copy preview; native creation/read-only enforcement also has runtime tests.
  'verify-project-instructions-preview.mjs',
  // Chromium renderer fixture; the sessions group covers native feedback IPC and disk output.
  'verify-feedback-export.mjs',
  // Project-level scheduling is a historical v017 contract. CI exercises v018
  // session ownership and verifies the old records are preserved but not run.
  'verify-cron-runtime.mjs',
  'verify-cron-management.mjs',
  // The Windows sessions workflow invokes these directly for BOTH package routes,
  // outside the generic source runner. scripts/ci-docs.mjs guards those calls.
  'verify-v018-process-electron.mjs',
  'verify-resident-plugin-host-electron.mjs',
  // Require the separately replayed task overlays, not the standard v018 payload.
  // See docs/RUNTIME_TASK_SETTINGS.md for the Windows Job and native Mac inputs.
  'verify-macos-task-candidate.mjs',
  'verify-managed-runtime-tasks-ui.mjs',
  'verify-provider-lifecycle.mjs',
  'verify-runtime-tasks-ui.mjs',
  // The opt-in resident overlay and its Job helper are intentionally not in
  // the regular candidate. These runners take explicit preview/control paths
  // or the two recorded Windows packages for the daily opt-in and rollback.
  'verify-resident-daily-opt-in.mjs',
  'verify-resident-desktop-update.mjs',
  'verify-resident-launcher.mjs',
  'verify-resident-profile-guard.mjs',
  // Exact published payloads and BVR's separately pinned Node project are local inputs.
  'verify-resident-published-marketplace.mjs',
  'verify-resident-step-executor.mjs',
  'verify-resident-switch-performance.mjs',
  'verify-windows-resident-job.mjs',
  // Cross-repository/native fixtures require explicit isolated paths and/or a prepared BVR checkout.
  // Native plugin protocol and consumer coverage also run in plugin-skeleton-native.test.ts.
  'verify-bvr-electron.mjs',
  'verify-bvr-host.mjs',
  'verify-bvr-settings-electron.mjs',
  'verify-plugin-starter.mjs',
  'verify-plugin-center-package.mjs',
  'verify-plugin-center-manual.mjs',
  // Hidden source Electron with explicit build/evidence paths and targeted lifecycle faults.
  'verify-plugin-removal-electron.mjs',
  // Large-package timing matrices require a controlled local filesystem baseline.
  // Functional catalog isolation and target verification run in protocol tests.
  'verify-plugin-target-reads.mjs',
  'verify-session-plugin-cold-start.mjs',
  // Cross-package SDK startup diagnostics and an explicitly supplied StepAudio release.
  'verify-session-plugin-startup.mjs',
  'verify-stepaudio-release.mjs',
  // Requires the independent managed StepAudio package from its own repository.
  'verify-managed-stepaudio-webui.mjs',
  // Actual pinned marketplace payloads; verified separately from the broker/unit fixtures.
  'verify-plugin-frontend-capabilities.mjs',
  // Requires a real local Steam Workshop library and an explicit source build.
  // CI protocol tests cover offer validation, Range and owned snapshot recovery.
  'verify-plugin-background.mjs',
  // Windows Electron requires a separately staged 0.1.0 market and a fresh evidence directory.
  // Protocol CI exercises independent package upgrades, storage isolation and cleanup.
  'verify-wallpaper-storage.mjs',
  // Independent candidate packages and native menus require isolated CI or approved foreground.
  'verify-plugin-broker-workflows.mjs',
  // Requires independent StepAudio and Catalyst distributions (docs/MODEL_SERVICES_VERIFICATION.md).
  // Protocol CI covers model routing, predictions, broker permissions and budgets.
  'verify-model-services.mjs',
  // Requires the actual companion source in an explicitly prepared separate checkout.
  'verify-external-connectors-electron.mjs',
  'verify-hermes-fresh-install-electron.mjs',
  // Windows LAN host wiring injects a source Electron entry and requires an
  // explicitly prepared v018 runtime. Loopback TLS is not phone or LAN acceptance.
  'verify-web-remote-electron.mjs',
  // Design-only Hermes onboarding fixture; installed resource coverage is checked separately.
  'verify-hermes-preview.mjs',
  // Standalone manager harness writes compiled native fixtures to an explicit local D: evidence root.
  // Actual installed main/side/window routing runs in verify-plugin-surfaces-electron above.
  'verify-plugin-windows.mjs',
  // Design-only preview; the production PluginCenter fixture is self-contained and runs above.
  'verify-plugin-center-preview.mjs',
  // Interactive local web preview requires its explicitly started preview server.
  'verify-tool-status-web.mjs',
  'verify-plugin-reload-web.mjs',
  'verify-plugin-lifecycle-preview.mjs',
  // Local theme visual matrix; optional geometry comparison uses a captured baseline.
  'verify-theme-materials.mjs',
  'verify-stellar-chrome.mjs',
  'verify-stellar-records.mjs',
  'verify-stellar-decisions.mjs',
  'verify-stellar-navigation.mjs',
  'verify-stellar-controls.mjs',
  'verify-stellar-effort.mjs',
  'verify-stellar-surfaces.mjs',
  'verify-stellar-settings.mjs',
  'verify-stellar-auxiliary.mjs',
  'verify-stellar-search.mjs',
  'verify-stellar-feedback.mjs',
  'verify-stellar-decision-stress.mjs',
  'verify-stellar-statuses.mjs',
  'verify-stellar-lettering.mjs',
  'verify-stellar-brand.mjs',
  'verify-stellar-emblem.mjs',
  // Startup choreography previews require the local Vite fixture server.
  'verify-startup-motion.mjs',
  'verify-startup-scenarios.mjs',
  'verify-theme-composition.mjs',
  'verify-theme-background-composition.mjs',
  'verify-theme-finishing.mjs',
  'verify-theme-idle.mjs',
  'verify-theme-navigation.mjs',
  'verify-theme-packs.mjs',
  'verify-theme-workspace.mjs',
  'verify-theme-composition-electron.mjs',
  // Personal-image editor/rendering matrices and isolated native import lifecycle.
  'verify-custom-background-settings.mjs',
  'verify-custom-background-rendering.mjs',
  'verify-custom-background-electron.mjs',
  // Requires an explicitly prepared isolated Electron build and runtime.
  'verify-theme-pack-electron.mjs',
  'verify-stellar-pencil.mjs',
  'verify-stellar-reading.mjs',
  // Comparative startup timings need a quiet machine; navigation correctness runs in CI above.
  'verify-session-navigation-performance.mjs',
  // Large-history picker timings are a local benchmark; model switching runs in CI above.
  'verify-model-switch-latency.mjs',
  // Before/after renderer timing needs controlled builds and a quiet host.
  // Continuous-list behavior runs in verify-context-virtualization above.
  'verify-context-performance.mjs',
  // Local renderer stress/visual matrices; comparisons require an identical browser and quiet host.
  // Native scroll, sidebar order/search, navigation and shared rendering checks remain in CI.
  'verify-long-session-interaction.mjs',
  'verify-panel-gesture.mjs',
  'verify-streaming-markdown.mjs',
  'verify-sidebar-interaction.mjs',
  'verify-viewport-highlight.mjs',
  // Real Electron coverage above complements these visual fixture matrices.
  'verify-cron-transcript.mjs',
  'verify-quit-confirmation.mjs',
  // Requires a separately obtained official bundle; deterministic protocol coverage is in unit tests.
  'verify-steppage-bundle.mjs',
  'verify-steppage-prepare.mjs',
  // Native preview loads a public HTTPS page; official modes use Step's CDN
  // and may require a dedicated test account. Protocol tests run in CI.
  'verify-sites-workbench.mjs',
  // Status RPC coverage runs in verify-summary-runtime; this is the visual fixture.
  'verify-session-status-view.mjs',
  // CLM visual fixtures; protocol tests and verify-command-dispatch cover the integration in CI.
  'verify-clm-panel.mjs',
  'verify-clm-preview.mjs',
  // Mock-data search preview; requires a local Vite server, not runtime integration acceptance.
  'verify-fulltext-search-preview.mjs',
  // Standalone visual fixture; production startup coverage is in verify-first-run.
  'verify-first-run-preview.mjs',
  // Isolated Remote UI only; this check starts its own Vite server and uses no real channels.
  'verify-remote-access-preview.mjs',
  'verify-remote-chat-preview.mjs',
  // Source-bundle instrumentation for before/after comparison; not a packaged-app probe.
  'verify-remote-startup-navigation.mjs',
  // Requires the separately started Remote navigation Vite preview.
  'verify-remote-startup-toast-preview.mjs',
  'verify-scheduled-tasks-preview.mjs',
  'verify-app-update-source.mjs',
  'verify-chat-quotes.mjs',
  // Requires the manually started quote-annotations Vite preview on port 5195.
  'verify-quote-annotations-fixture.mjs',
  // Supplemental browser fixtures require separate local Vite and Chrome instances.
  'verify-form-focus.mjs',
  'verify-session-reference-caret.mjs',
  'verify-skills-detail-preview.mjs',
  // The local theme matrix supplements verify-settings-dialog and verify-capabilities in CI.
  'verify-settings-field-focus.mjs',
  'verify-composer-action.mjs',
  'verify-context-panel.mjs',
  'verify-inspector-expansion.mjs',
  'verify-message-feedback.mjs',
  'verify-model-effort.mjs',
  'verify-residue.mjs',
  'verify-review-panel.mjs',
  'verify-stream-motion.mjs',
  'verify-summary-board.mjs',
  'verify-summary-resize.mjs',
  'verify-turn-changes.mjs',
  'verify-turn-undo.mjs',
];

// Platform-specific checks are covered by their native workflow, not Windows.
export const platformOnly = {
  macos: ['verify-macos-package.mjs', 'verify-macos-updater.mjs'],
  darwinCandidate: ['verify-darwin-resident-admission.mjs'],
};

// Every script is bounded, including assertion cleanup that never finishes.
export const defaultAcceptanceTimeout = 300_000;

// Keep explicit per-script limits independently adjustable.
export const acceptanceTimeouts = {
  'verify-workers-electron.mjs': 720_000,
  'verify-cron-v018-upgrade.mjs': 300_000,
  'verify-project-trust.mjs': 300_000,
  'verify-question-review.mjs': 300_000,
  'verify-windows-commands.mjs': 300_000,
  'verify-then-run.mjs': 300_000,
  'verify-context-maintenance.mjs': 300_000,
  'verify-clm-cancellation.mjs': 300_000,
  'verify-model-switch.mjs': 300_000,
  'verify-theme-bootstrap.mjs': 300_000,
};

export function validateInventory(files, groups = acceptanceGroups, excluded = localOnly, platforms = platformOnly) {
  if (Object.keys(groups).sort().join() !== [...windowsGroups].sort().join()) {
    throw new Error('Expected exactly the three Windows acceptance groups');
  }
  const registered = new Set();
  for (const [group, scripts] of [...Object.entries(groups), ['local-only', excluded], ...Object.entries(platforms)]) {
    if (!Array.isArray(scripts) || (group !== 'local-only' && scripts.length === 0)) throw new Error(`Empty acceptance group: ${group}`);
    for (const script of scripts) {
      if (!/^verify-[a-z0-9-]+\.mjs$/.test(script)) throw new Error(`Invalid acceptance script: ${script}`);
      if (registered.has(script)) throw new Error(`Duplicate acceptance script: ${script}`);
      if (!files.includes(script)) throw new Error(`Missing acceptance script: ${script}`);
      registered.add(script);
    }
  }
  for (const file of files) {
    if (!registered.has(file)) throw new Error(`Unassigned acceptance script: ${file}`);
  }
}

// macOS inherits shared coverage except explicit native or source-only probes.
// Native macOS terminal behavior is tested separately.
export const macosExclusions = {
  'verify-cold-submission-electron.mjs': 'Requires an unpacked Windows x64 resident-runtime package and the bundled node.exe.',
  'verify-resident-session-isolation.mjs': 'Requires the ordinary Windows x64 package with Resident and selected-tool policy.',
  'verify-resident-project-memory.mjs': 'Requires actual Windows Resident execution; verify-project-memory.mjs covers the independent CLI on both platforms.',
  'verify-worker-package.mjs': 'Requires the Windows x64 unpacked Desktop, DPAPI and bundled worker launcher.',
  'verify-windows-commands.mjs': 'Requires Windows executable discovery, Git Bash and PowerShell.',
  'verify-plugin-update-electron.mjs': 'Requires Windows Job Object process-tree release and session restoration; automatic release is not supported on macOS.',
  'verify-task-workspaces.mjs': 'Injects a source Electron entry point and cannot yet exercise the packaged macOS app.',
  'verify-workers-electron.mjs': 'Requires Windows DPAPI, local named pipes and the NTFS worker helper.',
  'verify-worker-existing-electron.mjs': 'Existing-session dispatch uses the Windows worker pairing, DPAPI and named pipe transport.',
};
// Append moved fixtures after each group's existing work (notably native RPC).
// Weights are source + packaged seconds from macOS receipts; see docs/CI.md.
const macosMoves = {
  runtime: ['verify-plugin-center.mjs', 'verify-plugin-surfaces-electron.mjs'],
  sessions: ['verify-mini-chat-preview.mjs', 'verify-btw.mjs', 'verify-fulltext-search.mjs',
    'verify-capabilities.mjs', 'verify-capability-diagnostics.mjs', 'verify-workflow-catalog.mjs'],
};
const movedInterfaceScripts = new Set(Object.values(macosMoves).flat());
export const macosAcceptanceGroups = Object.fromEntries(Object.entries(sharedAcceptanceGroups)
  .map(([group, scripts]) => [group, scripts.filter(script => !(script in macosExclusions)
    && !(group === 'interface' && movedInterfaceScripts.has(script)))]));
macosAcceptanceGroups.interface.push('verify-macos-updater.mjs');
macosAcceptanceGroups.sessions.push('verify-turn-undo.mjs');
for (const [group, scripts] of Object.entries(macosMoves)) macosAcceptanceGroups[group].push(...scripts);

export function macosGroupScripts(group) {
  // Exercise CPU/resource-sensitive RPC fixtures before the longer UI suites.
  // Both source and package still run the identical complete serial inventory.
  if (group === 'all') return ['runtime', 'interface', 'sessions'].flatMap(name => macosAcceptanceGroups[name]);
  if (!windowsGroups.includes(group)) throw new Error(`Unknown macOS acceptance group: ${group}`);
  return macosAcceptanceGroups[group];
}

export function validateMacosInventory(files) {
  validateInventory(files);
  for (const [script, reason] of Object.entries(macosExclusions)) {
    if (!Object.values(acceptanceGroups).flat().includes(script) || !reason.trim()) {
      throw new Error(`Invalid macOS exclusion: ${script}`);
    }
  }
  const included = macosGroupScripts('all');
  if (new Set(included).size !== included.length) throw new Error('Duplicate macOS acceptance script');
  for (const script of Object.values(acceptanceGroups).flat()) {
    if (!included.includes(script) && !(script in macosExclusions)) throw new Error(`Unassigned macOS acceptance script: ${script}`);
  }
}
