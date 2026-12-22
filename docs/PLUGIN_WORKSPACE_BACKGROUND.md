# Plugin Workspace Background

A recorded, running managed WebUI may request one temporary workspace
background. Its manifest must declare `appearance.background.apply` in
`webui.host.permissions` (frontend host version 1). Installation is not
approval. Offline, floating, external and unverified pages are not supported.
The managed panel must stay visible and selected from request through approval;
closing and reopening it does not preserve pending consent.

The managed service receives `backgroundOffers` in its private
`dfsc-webui-init` process message. It atomically publishes the selected asset
in that launch-specific directory as a fresh UUID plus `.png`, `.jpeg` or
`.mp4`. Do not send the directory to the plugin page. The page requests:

```js
await dfscHost.invoke(crypto.randomUUID(), 'appearance.background.apply', {
  operation: 'apply', offer: offerId, format: 'mp4', title: 'Selected wallpaper',
});
```

The one-use offer is not a path or URL. Remove it when the request settles
and expire unused offers. DFSC rejects linked, changed, stale and oversized
sources, takes a snapshot before confirmation, and plays that snapshot rather
than reopening the plugin source. The title in the prompt is plugin-provided.

Success returns a `revision`. The owner can request `{ operation: 'restore',
revision }`; the user can restore from Appearance without the plugin. Desktop
remembers up to 256 recently edited plugin/asset combinations per profile.
Only fields adjusted in Appearance override personal defaults on a later
approved application. The key binds the plugin ID and installation instance to the exact snapshot bytes:
renaming or making a fresh offer preserves adjustments; re-encoding may not.
The host stores no media, paths, title, activation or consent in this preference
file. An in-place upgrade keeps adjustments; a new installation cannot inherit
them. Clear plugin preferences in the plugin's Permissions tab forgets the
installation's adjustments without changing the active wallpaper. Subsequent
edits remember only the newly adjusted fields. Plugins cannot read or set
these adjustments. Personal settings remain
separate. Closing the gallery leaves a committed wallpaper in place. Stopping
or replacing its service, removing the plugin, or exiting Desktop revokes it.

PNG and JPEG use the existing 12 MiB and native decode limits and require an
`image-v1` replacement slot. MP4 limits are 256 MiB, 4096 pixels per edge,
8,847,360 pixels total, and 10 minutes, subject to Electron codec support.
Only built-in themes allow MP4 in this revision. Existing image-only themes
do not opt into motion. Hidden or covered video is paused. Reduced motion
uses the personal/theme fallback. A main player error restores the personal
or theme background; a MiniChat-only error falls back only in MiniChat.
Both windows share the chosen asset and options, not a frame clock.

The host's private Range playback is not an API for plugin pages. There is no
general local file, remote URL or Workshop code execution grant. A native
service still runs under the current OS user; this contract is not an OS sandbox.

From `Desktop/`, stage the Wallpaper Engine example with:

```powershell
node scripts/stage-wallpaper-marketplace.mjs '<new absolute marketplace directory>'
```

Add that directory as a local source in a compatible host. This stages only
the example, not the user's library, and does not publish to the community.

### Gallery preference acceptance

Wallpaper Engine 0.2.0 declares `webui.host.storage: ["plugin"]` and uses the
frontend SDK to remember the last selected project ID. This restores a preview,
not a background, grant or restore revision. Old selections were not persisted.

On Windows with a compatible source build, staged runtime and port 47661 free,
run from `Desktop/` with a trusted original 0.1.0 marketplace staged from the
previous checkout and a new output directory:

```powershell
node scripts/verify-wallpaper-storage.mjs '<0.1.0 marketplace>' '<new evidence directory>'
```

The default run redirects both isolated package copies to a fixture library.
Append `--real-library` to use unmodified packages with a nonempty local Steam
gallery. The hidden test checks upgrade, restart, renderer crash, preference
reset and reinstall. It never approves a background or writes to Steam.
