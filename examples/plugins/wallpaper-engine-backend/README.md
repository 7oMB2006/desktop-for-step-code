# Wallpaper Engine for DFSC

This Windows reference plugin uses the local marketplace and the
`appearance.background.apply` capability in a DFSC build that includes it.
Older hosts cannot open this workbench. This is not a community publication.

Add the staged directory as a local marketplace, install Wallpaper Engine,
then open its workbench. Select an item and choose Set as background. DFSC
confirms each change. Use Appearance to adjust or restore the background
without editing the saved personal image.

Version 0.2.0 uses the structured frontend storage API on supporting clients.
Opening the gallery restores the last selected project's preview if it is still
in the library. Only its opaque ID is saved, not the search text, file paths,
media, approval or restore revision. Opening never applies a background.
Version 0.1.0 had no durable selection to migrate. Clearing plugin preferences
resets the selection; reinstalling starts fresh. No backend directories are
required for this preference.

The managed Node service reads Steam installation metadata and named Workshop
and local project assets. It publishes a path-free gallery through its
authenticated loopback listener. It makes no outbound calls, changes no Steam
files and does not control the Windows desktop. Workshop HTML, applications
and scenes are not executed or unpacked. Only their image covers may apply.
The pilot-specific Stellar live renderer and Workshop properties are not part
of this capability. Original media does not enter the market or model context.

The native service runs with the current OS user's permissions, not in an OS
sandbox. See the DFSC host documentation for the separate media handoff.
