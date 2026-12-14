# DFSC Android Remote

This is the Android LAN Remote Beta. Use it with the Windows Desktop build
from the same branch. The app and the Desktop browser preview use the same workbench in
`Desktop/android-remote/`: Desktop Markdown, compact tool groups, project and
chat directory, tasks, turn changes, conversation turns, and the fixed composer.
The phone keeps the rails as swipe-open drawers; wide layouts can dock both.
Android owns QR scanning, TLS pinning, access and all network requests. Its
WebView loads bundled assets only. Live updates use HTTPS snapshots, not SSE.

With a matching Desktop build, an Android QR pairs the device with the entire
Desktop workbench after one confirmation on the computer. The phone can switch
projects, including projects added later, and open or start chats in the separate
Independent chats group. Starting an independent draft does not create a project,
workspace or runtime; Desktop allocates its workspace on the first send.
Sending, task takeover, permission switching and schedule management are included where
the host supports them. The fixed composer keeps a draft
and reading position per conversation, supports quoting and annotating
selected text with a return-to-source action, and can launch a normal,
Plan, Goal, Ultracode or completion-review turn. Goal runs started on the phone
follow the host's unattended permission rules; they do not receive the local
Desktop override that can request tool approvals during a Goal. A paired workspace device can
switch an existing chat among Ask, Approve for Me and Full Access. New-chat
choices are applied on first send. When Step Code requires acknowledgment for
Full Access, the phone shows the same choices as Desktop; cancelling keeps the
draft and does not send it. A session-only grant is not replayed after its
runtime closes. The phone can select a model and thinking level for the next
send. Task takeover covers visible tool approvals, structured questions,
Plan decisions and eligible current-turn stops. Unconfirmed sends keep their
original receipt ID; checking it does not send anything again.

New browser pairings also use one local confirmation for the entire workbench,
with browser text sending and task takeover. Browser TLS trust is separate and
the browser cannot inherit Android's grant or change chat permission presets.
Older scoped grants are not upgraded automatically.

The gear in the chat directory opens Android settings. Theme and workbench
language are stored only on the device. Connection shows the current Desktop
grant and the confirmed disconnect action; it cannot change remote permissions.

The chat directory opens **Usage** and **Schedules** for registered projects.
Usage shows the last 365 Desktop dates, by token source and main-chat count.
It does not expose model-level records or billing. Schedules show online
hosts, offline durable jobs, and recorded run history with available chat
links. The workspace grant allows creating, editing, pausing, resuming and
deleting eligible jobs on online hosts. The phone creates five-field Cron
schedules and displays fixed-interval and absolute-time jobs without converting
their timing. Starting or recovering a scheduler remains a Desktop action. Writes
with uncertain outcomes are not retried: refresh the list before submitting
again.

With a matching Desktop build, the transcript renders Markdown and Mermaid,
images already attached to messages, and supported workspace images (including
SVG) linked as Markdown images. Tap an image or diagram to enlarge it. The
completed turn's delivery strip saves supported files through the Android
system picker. Image previews are limited to 4 MiB and file downloads to
16 MiB. The phone cannot upload attachments or browse arbitrary Desktop files;
Desktop-local website previews still open only in Desktop. There is no cloud
account, relay, cleartext fallback or access when Desktop is closed.

## Build

Install the `Desktop/` dependencies first. Use JDK 17, Android SDK Platform 36,
and Build-Tools 35.0.0. Set `JAVA_HOME` and `ANDROID_HOME` for this shell.
To compile and run native checks without producing an APK, run from `Android/`:

```powershell
.\gradlew.bat :app:compileDebugJavaWithJavac :app:testDebugUnitTest :app:lintDebug
```

For a device trial, run `.\gradlew.bat :app:assembleDebug`. The test APK is
`app/build/outputs/apk/debug/app-debug.apk`. This is a debug-signed, Android 9+
preview, not a distributed release. Its installed Android System WebView
must support native popovers.

## Desktop UI Preview

From `Desktop/`, run `corepack pnpm exec vite --host 127.0.0.1 --port 5215`
and open `/tests/fixtures/android-remote-composer.html` on that server.
The fixture uses the same Android workbench and adds a scenario toolbar. Use
`?chat=existing`, `?chat=new`, `?stage=pair`, `?stage=pending` or `?stage=read-only`
to choose a state. `?stage=schedule-read-only` allows chat but not schedule
management; `?host=legacy` previews a Desktop without Android permission
switching. `?layout=wide` starts with the docked layout in a wide browser.
Use `?chat=existing&context=full` to fill the Desktop context row with example
quotes, annotations, queued messages and running changes; queue and change
data here are simulated. Use `?chat=media` to preview Markdown, Mermaid,
PNG/SVG and the delivery strip, with sample downloads handled by the browser.
Model, thinking level, and Full Access changes in the fixture are illustrative;
they do not change Desktop settings or send anything to a host. Verify scanning,
the Android keyboard, and the resume/revocation lifecycle on the real device.

## Phone Acceptance

Use a fresh isolated Desktop host with fixture conversations. From `Desktop/`,
build the renderer, set `DESKTOP_WEB_REMOTE_PHONE_ANDROID=1` and run `node scripts/prepare-web-remote-phone.mjs
"<isolated host>" <verified WLAN IPv4>`. The fixture selects the tested network
in a fresh profile without importing any certificate. Do not alter the daily
profile, DNS, Windows network category, or firewall to make a test pass.

1. Connect the phone and computer to the same trusted LAN. In the fixture
   Desktop, choose **Enable Android LAN access** after the tester is ready.
   Confirm the network when Windows marks it Public. The **Android QR**
   appears when the listener is ready; the one-use code lasts two minutes.
2. Scan the code in DFSC Remote. Verify that the phone waits and displays no
   catalog before a local approval. Click **Connect this device** in Desktop;
   no project or capability selection is required. Browser pairing codes must
   not pair the Android app.
3. Open both fixture projects and the independent chat. Verify older messages
   load in the first project. Start an independent draft and open the model
   picker; no new chat should appear yet. Send its first message and refresh
   the directory; the chat should appear under Independent chats on the phone
   and Desktop, without a new project. Add a project in Desktop and refresh
   the phone directory; it should appear without pairing again.
4. Start a new Ask conversation and send a message. While the answer arrives,
   confirm the input stays above the keyboard, composing with an IME does not
   send, and screenshots work in the foreground. Select some reply text,
   quote it, expand the reference bar, remove a quote and send the rest.
   Return to an existing conversation and verify its permission display.
5. In new conversations, check Plan, Goal, Ultracode and completion review.
   To verify Goal completion requiring tool execution, explicitly choose
   Approve for Me for the fixture Goal. Ask must not silently switch presets
   or receive a Desktop-only approval.
   Compare all three permission tiers in new and existing conversations.
   Check cancellation with Android Back, no duplicate on receipt lookup, and
   sending from a chat already in Full Access without another prompt.
   Confirm connecting the phone did not change an existing Ask chat. To exercise task takeover, use the
   fixture prompts `PHONE-QUESTION`, `PHONE-PLAN` (with Plan selected),
   `PHONE-INSPECT` and `PHONE-STOP`. Confirm a question is presented separately
   from the permission to ask it. Confirm task/changes records and exact stops.
6. Interrupt connectivity after sending and verify checking the receipt does
   not send again. Revoke the phone from Desktop both while viewing a session
   and while the app is backgrounded. There must be no old content on resume
   after revocation (including in the recent-apps thumbnail).
7. Cancel or decline a new proposal and verify it cannot claim access.
   Force-stop and reopen the app; the previous grant is not restored.
8. Open a fixture conversation containing a Mermaid diagram, an inline PNG or
   SVG, and a file delivery. Enlarge the images, switch the diagram between
   source and preview, then cancel the system save picker once and save on the
   second attempt. Compare the saved file with the original. Revoke the
   connection while the save picker is open and verify no file bytes are
   transferred on return. Shut down the listener and quit the isolated host.

For project tools, check the selected project's dates, tap a heatmap day,
and open a scheduled task or a linked history chat. Start an eligible fixture
host in Desktop, then create a task scheduled for a future date, edit it,
pause and resume it, and delete it without re-pairing. Confirm a cold project
still cannot be started or recovered on the phone.

In Desktop, open **Remote access > LAN access**, choose the LAN interface and
select **Enable Android LAN access**. Desktop creates a self-signed HTTPS leaf
for that IPv4 and protects its private key with the OS in the Desktop profile.
It reuses the leaf for that IP until it is within a day of expiration, or
replaces it on explicit enable if the IP changed or the saved identity is no
longer usable. Quitting or stopping access still clears every device grant;
Desktop never resumes listening by itself.

The app verifies the scanned leaf fingerprint, validity and exact IPv4 SAN.
It does not need a system CA, domain name or certificate import. Pinning
does not identify the scanning app to Desktop, so local approval is still
mandatory. The app does not save the QR, device grant or transcript. The
automatic listener serves the Android API, not the browser UI. Browser users
need browser-trusted HTTPS under **Advanced: Browser and custom certificate**;
the same manual PEM route can still generate an Android QR when the certificate
matches the selected LAN IP.
