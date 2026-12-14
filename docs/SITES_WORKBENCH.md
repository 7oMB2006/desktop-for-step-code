# Sites Workbench

The Compass entry next to Usage opens Sites. It does not start, borrow, or reload a conversation. If StepPage's runtime files are missing, use **Install and prepare** to download and verify the pinned official artifact. A preinstalled manifest is not the same as runtime files being ready, and ready files do not imply account authorization.

The workbench reuses `STEPFUN_API_KEY` explicitly configured for the managed `steppage__steppage` server. If it is absent, enter a Step API key with access to the sites and choose **Save and verify**. This writes back to the same plugin configuration and retries the list without a session restart. It neither keeps a separate key nor changes an already-running session. Desktop sign-in, model provider keys, process environment credentials, and custom MCP transports are not credential sources.

Electron main can list sites, read a site and its versions, and mint a historical preview when the user selects a version. The renderer cannot select a tool, pass a preview URL, or receive the issued historical link. In-app previews run in a separate in-memory, sandboxed browser session without Desktop IPC or browser profile cookies. Preview navigation is scoped to the returned HTTPS origin; network requests go through the public-address broker, permissions and downloads are denied. Opening the public live site in the system browser is a separate action.

Visible, published list rows can show a favicon from the public site. Desktop reads the page's same-origin icon declaration or `/favicon.ico` without account credentials or cookies, and caches the bounded image in memory. The list never waits for it. Unpublished, missing or unreadable icons keep the fixed globe slot.

New and Edit open fresh, unsent conversation drafts. Edit retains the exact StepPage site ID and requires a local project with the site's sources. A preview does not restore project files. The workbench has no publish, rollback, or delete action.

## Local verification

From `Desktop`, run `pnpm typecheck`, `pnpm exec tsx --test tests/site-workbench.test.ts`, `pnpm build`, then `node scripts/verify-sites-workbench.mjs` with a staged runtime available. The protocol suite runs in CI; the native fixture runs locally because it loads a public HTTPS page. It uses a separate profile and synthetic site records, so it does not demonstrate authorized StepPage account access. Real read-only acceptance requires a dedicated StepPage account/key and an existing site with at least one historical version. Do not use a daily profile or perform site mutations for that check.

Run `node scripts/verify-sites-workbench.mjs --official-no-key` to exercise the hash-pinned official artifact preparation and the missing-authorization flow with the unmodified build. To verify authorized access, run `node scripts/verify-sites-workbench.mjs --official-read-only`. Enter only a dedicated test key **in the isolated app**, open a published test site, wait for the terminal to confirm the live preview, then select an accessible earlier version. The verifier records only the outcome, never the key, site name, preview address or screenshot. It closes the isolated app and removes its profile when the run ends.
