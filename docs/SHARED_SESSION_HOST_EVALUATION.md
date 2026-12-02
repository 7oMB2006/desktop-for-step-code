# Shared Step Code execution process evaluation

**Decision: retain one Step Code execution process per live session.** A single shared Step Code execution process did not preserve the Windows process ownership and native extension compatibility that Desktop relies on. This does not reject a resident coordinator, `sessionId` routing, or JSONL RPC. The Electron main process already coordinates sessions while the app is running; moving that coordinator would not by itself remove the cold start of a session whose worker is absent.

## What was tested

The native RPC probe used the Windows x64 `v018` stage: Step Code `5309624e5deff3d8fee031f0853fe7e07bc68801`, Node `24.16.0`, 37 ordered patches, and 90 patched-source hashes in the staged manifest. It compared independent processes with two session threads routed by `sessionId` in a single process. Both cases use a loopback model fixture, actual Step Code `run_command`, native JS extensions, and the checked-in PowerShell Windows Job supervisor.

| Observation | Independent processes | Shared execution process |
| --- | --- | --- |
| A's process ownership check rejects B's listener | Yes | No |
| A can prove it has no child payload while B still listens | Yes | No |
| Both native extensions see their own project through `process.cwd()` and bare relative reads | Yes | No |
| B's JSONL RPC responds and its Job still recognizes the listener after A closes | Yes | Yes |

The shared process could route two sessions over JSONL RPC; routing was not the failure. A was still streaming when B's actual tool started a listener in B's working directory, but passing that directory to the tool did not change process-wide `cwd` for native extensions. A session ID also cannot change which OS Job owns a child. The checks matter for the [current-turn preview exception](../Desktop/electron/main.ts) and [plugin process release](../Desktop/electron/plugin-ownership.ts). An RPC acknowledgement, a thread exit, or a failed handshake is not OS evidence that a session's children are gone. In the shared case, closing A means closing its execution thread, not releasing A's children from the shared Job.

A separate synthetic control showed that a child explicitly launched by the supervisor enters its nested Job, while a child spawned directly from the shared host stays only in the outer Job. That rules out reusing the outer Job as per-session proof or relying on a partial launcher hook. On the pinned Step Code, `--sdk-stdio` rejects a second active query with `SESSION_BUSY`; embedding the SDK can create multiple sessions but does not supply an executor that isolates native JS extensions or a uniform launcher for foreground and background shells, stdio MCP, and native extension subprocesses. Neither `--sdk-stdio` nor a new HTTP transport would fix the observed ownership and `cwd` failures.

## Reproduce on Windows

Use a trusted Windows runtime built by this checkout; see [Build from Source](../README.md#build-from-source) through `stage:runtime`. The fixtures require native Windows PowerShell with `Add-Type`, `Get-NetTCPConnection`, and Windows Job creation available, including nested Jobs for the synthetic control. From the repository root:

```powershell
$Stage = (Resolve-Path -LiteralPath '.\Desktop\runtime').Path
& "$Stage\node\node.exe" .\Desktop\scripts\verify-shared-runtime-rpc-job.mjs "$Stage"
& "$Stage\node\node.exe" .\scripts\probe-windows-session-job.mjs
```

`verify-shared-runtime-rpc-job.mjs` requires the explicit stage path and its own Node binary. It compares the manifest's runtime pin, ordered patches, and patched-source hash entries with the checkout, and checks the Node binary hash against the manifest. The reported manifest, bundle, Node, and launcher hashes identify the tested bytes; they do not establish trust in an arbitrary supplied build. Success means both the independent positive controls and the **expected failures** of the shared case were observed: `canReuseCurrentJobProofForSharedHost: false`, with B still routed and listening after A closes in both cases. The report also confirms the test Jobs were released and whether the temporary profile was removed.

`probe-windows-session-job.mjs` is a separate synthetic control that runs with Node 24 and the same checked-in PowerShell supervisor without staged Step Code. It proves independent Job release, shared Job attribution, and the difference between a supervised child assigned to a nested Job and a child launched directly from the host.

Both probes use disposable profiles, random Job names, and ephemeral loopback listeners. If shutdown cannot be confirmed, the affected profile is retained and reported with the failure. Neither probe launches Electron, the compiled helper, an installer, or a marketplace plugin. Neither uses the user's credentials or profile.

## Criteria for reopening

- Prove overlapping native A/B sessions in one Step Code execution process in both the same project and different projects. A directory must never stand in for session identity.
- Atomically scope foreground and background shell children and stdio MCP to the owning session. Native JS extensions must preserve their existing workspace and subprocess behavior, or incompatible extensions must fall back to a dedicated process **before** loading.
- Deny A ownership of B's listener and confirm A's children have released at the OS level without terminating or disconnecting B. Verify target-only plugin reload, failure recovery, approvals, cancellation, and active background work through Desktop. Show that existing sessions and extensions still work with the dedicated process path and that rollback does not require rewriting session history or profile data.
- In a matched native Desktop test, improve cold switch click-to-`prompt` acknowledgement P95 by at least 30% versus the dedicated-worker baseline, with no warm switch or history-display regression. Acknowledgement means successful RPC acceptance of the submitted prompt, not the first model token or an enabled composer.

Until those hold, keep the existing process ownership boundary. This decision is not a performance result for an integrated host and does not certify real-account, marketplace, compiled-launcher, macOS, or release acceptance.
