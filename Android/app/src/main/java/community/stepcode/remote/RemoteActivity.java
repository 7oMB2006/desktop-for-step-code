package community.stepcode.remote;

import android.Manifest;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.WindowManager;
import android.widget.Toast;
import androidx.activity.ComponentActivity;
import androidx.activity.OnBackPressedCallback;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import java.io.IOException;
import java.security.GeneralSecurityException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.function.Consumer;
import javax.net.ssl.SSLException;
import org.json.JSONException;
import org.json.JSONObject;

public final class RemoteActivity extends ComponentActivity {
    private enum Phase { IDLE, PAIRING, WAITING, CONNECTED }
    private interface Request<T> { T run(RemoteClient client) throws Exception; }
    private record OutputSave(RemoteClient owner, int request, String session, String asset) {}

    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private final ExecutorService projectIo = Executors.newFixedThreadPool(2);
    private final Runnable poll = this::poll;
    private final OnBackPressedCallback back = new OnBackPressedCallback(false) {
        @Override public void handleOnBackPressed() { goBack(); }
    };
    private RemoteWorkbenchView workbench;
    private ScannerView scanner;
    private Phase phase = Phase.IDLE;
    private RemoteClient client;
    private String host;
    private volatile int accessEpoch;
    private int presentation, generation, inTransit, notice;
    private boolean foreground, gated, destroyed, pollInFlight, scanOnResume;
    private long waitingUntil;
    private OutputSave outputSave;
    private Uri outputDestination;
    private boolean outputInFlight;
    private final ActivityResultLauncher<String> outputPicker =
            registerForActivityResult(new ActivityResultContracts.CreateDocument("application/octet-stream"), this::chooseOutputDestination);
    private final ActivityResultLauncher<String> cameraPermission =
            registerForActivityResult(new ActivityResultContracts.RequestPermission(), granted -> {
                if (granted) {
                    if (foreground) scanQr();
                    else scanOnResume = true;
                } else {
                    notice = R.string.camera_denied;
                    present();
                }
            });

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        if (Build.VERSION.SDK_INT >= 33) setRecentsScreenshotEnabled(false);
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        workbench = new RemoteWorkbenchView(this, this::receive, () -> {
            workbench.dispose();
            finish();
        });
        ViewCompat.setOnApplyWindowInsetsListener(workbench.root, (view, insets) -> {
            var safe = insets.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
            int keyboard = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom;
            view.setPadding(safe.left, safe.top, safe.right, Math.max(safe.bottom, keyboard));
            return insets;
        });
        getOnBackPressedDispatcher().addCallback(this, back);
        showContent(false);
        present();
    }

    @Override public void onConfigurationChanged(Configuration config) {
        super.onConfigurationChanged(config);
        workbench.updateTheme(this);
        if (scanner == null) setBarAppearance(false);
        present();
    }

    @Override protected void onResume() {
        super.onResume();
        foreground = true;
        if (Build.VERSION.SDK_INT < 33) getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
        if (scanner != null) scanner.resume();
        else if (scanOnResume) { scanOnResume = false; scanQr(); }
        present();
        schedule(0);
        writeOutputIfReady();
    }

    @Override protected void onPause() {
        foreground = false;
        accessEpoch++;
        main.removeCallbacks(poll);
        if (scanner != null) scanner.pause();
        if (phase == Phase.CONNECTED) {
            if (Build.VERSION.SDK_INT < 33) getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
            gated = true;
            notice = 0;
            workbench.conceal();
            present();
        }
        super.onPause();
    }

    @Override protected void onDestroy() {
        destroyed = true;
        accessEpoch++;
        main.removeCallbacksAndMessages(null);
        retireClient();
        if (workbench != null) workbench.dispose();
        io.shutdown();
        projectIo.shutdown();
        super.onDestroy();
    }

    private void setBarAppearance(boolean scanning) {
        boolean light = !scanning && getResources().getBoolean(R.bool.light_bars);
        var bars = WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        bars.setAppearanceLightStatusBars(light);
        bars.setAppearanceLightNavigationBars(light);
    }

    private void showContent(boolean scanning) {
        setBarAppearance(scanning);
        var root = scanning ? scanner : workbench.root;
        setContentView(root);
        ViewCompat.requestApplyInsets(root);
    }

    private void scanQr() {
        if (!foreground || phase != Phase.IDLE || scanner != null) return;
        if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            cameraPermission.launch(Manifest.permission.CAMERA);
            return;
        }
        notice = 0;
        scanner = new ScannerView(this, code -> {
            if (scanner == null || !foreground) return;
            closeScanner();
            beginPair(code);
        }, this::closeScanner, () -> {
            if (scanner == null) return;
            notice = R.string.camera_unavailable;
            closeScanner();
        });
        present();
        showContent(true);
        scanner.resume();
    }

    private void closeScanner() {
        if (scanner == null) return;
        scanner.pause();
        scanner = null;
        showContent(false);
        present();
    }

    private void beginPair(String scanned) {
        PairingOffer offer;
        try {
            offer = PairingOffer.parse(scanned);
            client = new RemoteClient(offer);
        } catch (IllegalArgumentException error) {
            notice = R.string.invalid_qr; present(); return;
        } catch (GeneralSecurityException error) {
            notice = R.string.certificate_changed; present(); return;
        }
        phase = Phase.PAIRING;
        host = offer.origin.getHost();
        notice = 0;
        present();
        executePairing(c -> { c.pair(offer.code, "DFSC Android"); return null; }, ignored -> {
            phase = Phase.WAITING;
            waitingUntil = SystemClock.elapsedRealtime() + 5 * 60_000;
            present(); schedule(0);
        }, error -> drop(error instanceof SSLException ? R.string.certificate_changed :
                status(error, 403) ? R.string.invalid_code : R.string.not_connected));
    }

    private <T> void executePairing(Request<T> request, Consumer<T> success, Consumer<Exception> failure) {
        RemoteClient owner = client;
        if (owner == null || pollInFlight) return;
        pollInFlight = true;
        io.execute(() -> {
            try {
                T result = request.run(owner);
                main.post(() -> completePairing(owner, () -> success.accept(result)));
            } catch (Exception error) {
                main.post(() -> completePairing(owner, () -> failure.accept(error)));
            }
        });
    }

    private void completePairing(RemoteClient owner, Runnable done) {
        if (destroyed || owner != client) return;
        pollInFlight = false;
        done.run();
    }

    private void schedule(long delay) {
        main.removeCallbacks(poll);
        if (foreground && (phase == Phase.WAITING || phase == Phase.CONNECTED && gated)) main.postDelayed(poll, delay);
    }

    private void poll() {
        if (!foreground || pollInFlight || client == null) return;
        if (phase == Phase.WAITING) {
            if (SystemClock.elapsedRealtime() >= waitingUntil) { drop(R.string.pairing_expired); return; }
            int epoch = accessEpoch;
            executePairing(RemoteClient::claim, claimed -> {
                if (claimed) {
                    phase = Phase.CONNECTED;
                    // A delayed claim cannot make a backgrounded client visible on resume.
                    gated = !foreground || epoch != accessEpoch;
                    notice = 0;
                    present(); schedule(0);
                } else {
                    if (notice != 0) { notice = 0; present(); }
                    schedule(2000);
                }
            }, error -> {
                if (error instanceof SSLException) drop(R.string.certificate_changed);
                else if (status(error, 401) || status(error, 403)) drop(R.string.pairing_expired);
                else { notice = R.string.lost_connection; present(); schedule(3500); }
            });
        } else if (phase == Phase.CONNECTED && gated) {
            final int epoch = accessEpoch;
            executePairing(c -> { c.checkAccess(); return null; }, ignored -> {
                if (epoch != accessEpoch || !foreground) { schedule(0); return; }
                gated = false;
                notice = 0;
                present();
                writeOutputIfReady();
            }, error -> {
                if (epoch != accessEpoch || !foreground) { schedule(0); return; }
                accessFailure(error);
            });
        }
    }

    private void receive(JSONObject event) {
        if (destroyed || isFinishing()) return;
        switch (event.optString("type")) {
            case "presented" -> {
                int drawn = event.optInt("id", -1);
                if (drawn == presentation && foreground && scanner == null) workbench.reveal(drawn, () -> {
                    if (drawn == presentation && foreground && scanner == null && !destroyed) workbench.uncover();
                });
            }
            case "back-result" -> { if (foreground && scanner == null && !event.optBoolean("handled")) moveTaskToBack(true); }
            case "request" -> request(event.optInt("id", -1), event.optString("action"), event.optJSONObject("input"));
            default -> { }
        }
    }

    private void request(int id, String action, JSONObject input) {
        if (id < 1) return;
        // A disappearing workbench may cancel its own outstanding native confirmation.
        boolean cancelPermission = RemoteWorkbenchRequests.cancelPermission(action, input);
        if (!foreground && !cancelPermission) { workbench.result(id, null, "cancelled"); return; }
        switch (action) {
            case "scan" -> {
                if (phase == Phase.IDLE && scanner == null) scanQr();
                else { workbench.result(id, null, "cancelled"); return; }
            }
            case "cancel" -> {
                if (scanner != null) closeScanner();
                if (phase == Phase.PAIRING || phase == Phase.WAITING) drop(0);
            }
            case "retry" -> schedule(0);
            case "disconnect" -> drop(R.string.disconnected);
            default -> {
                RemoteClient owner = client;
                if (owner == null || phase != Phase.CONNECTED || gated && !cancelPermission || scanner != null
                        || !RemoteWorkbenchRequests.supports(action, owner.workbench, owner.projectTools, owner.modelPicker, owner.permissionPicker) || inTransit >= 6) {
                    workbench.result(id, null, "cancelled"); return;
                }
                if (action.equals("saveOutput")) { beginOutputSave(owner, id, input); return; }
                int epoch = accessEpoch;
                inTransit++;
                boolean backgroundRequest = RemoteWorkbenchRequests.backgroundRequest(action);
                (backgroundRequest ? projectIo : io).execute(() -> {
                    if (epoch != accessEpoch && !cancelPermission) {
                        main.post(() -> completeRequest(owner, epoch, id, null, null, true, backgroundRequest));
                        return;
                    }
                    try {
                        Object result = RemoteWorkbenchRequests.readOrWrite(owner, action, input == null ? new JSONObject() : input);
                        main.post(() -> completeRequest(owner, epoch, id, result, null, false, backgroundRequest));
                    } catch (Exception error) {
                        main.post(() -> completeRequest(owner, epoch, id, null, error, false, backgroundRequest));
                    }
                });
                return;
            }
        }
        workbench.result(id, null, null);
    }

    private void beginOutputSave(RemoteClient owner, int id, JSONObject input) {
        String session = input == null ? "" : input.optString("sessionId"), asset = input == null ? "" : input.optString("id");
        String name = input == null ? "" : input.optString("name");
        if (outputSave != null || input == null || input.length() != 3 || !session.matches(RemoteClient.TOKEN)
                || !asset.matches(RemoteClient.TOKEN) || name.length() > 320 || name.isBlank()
                || name.equals(".") || name.equals("..") || name.matches("(?s).*[\\\\/:*?\"<>|\\p{Cntrl}].*")) {
            workbench.result(id, null, "cancelled"); return;
        }
        var save = new OutputSave(owner, id, session, asset);
        outputSave = save;
        int epoch = accessEpoch;
        projectIo.execute(() -> {
            try {
                if (epoch != accessEpoch) throw new IOException("Save cancelled");
                owner.checkOutput(session, asset);
                main.post(() -> {
                    if (destroyed || save != outputSave) return;
                    if (!foreground || gated || epoch != accessEpoch) { finishOutput(save, "cancelled", null); return; }
                    try { outputPicker.launch(name); }
                    catch (RuntimeException error) { finishOutput(save, null, error); }
                });
            } catch (Exception error) {
                main.post(() -> finishOutput(save, null, error));
            }
        });
    }

    private void chooseOutputDestination(Uri uri) {
        if (outputSave == null) return;
        if (uri == null || !"content".equals(uri.getScheme())) {
            finishOutput(outputSave, "cancelled", null);
            return;
        }
        outputDestination = uri;
        writeOutputIfReady();
    }

    private void writeOutputIfReady() {
        OutputSave save = outputSave;
        Uri uri = outputDestination;
        if (save == null || uri == null || outputInFlight || !foreground || gated || save.owner != client) return;
        outputInFlight = true;
        int epoch = accessEpoch;
        projectIo.execute(() -> {
            try {
                if (epoch != accessEpoch) throw new IOException("Save cancelled");
                // Revalidate this specific session and file after the picker returns.
                byte[] bytes = save.owner.media(save.session, save.asset, false).bytes();
                if (epoch != accessEpoch) throw new IOException("Save cancelled");
                try (var stream = getContentResolver().openOutputStream(uri, "wt")) {
                    if (stream == null) throw new IOException("Save destination unavailable");
                    stream.write(bytes);
                }
                main.post(() -> finishOutput(save, "saved", null));
            } catch (Exception error) {
                main.post(() -> finishOutput(save, null, error));
            }
        });
    }

    private void finishOutput(OutputSave save, String status, Exception error) {
        if (destroyed || save != outputSave) return;
        outputSave = null;
        outputDestination = null;
        outputInFlight = false;
        if (error != null) {
            workbench.result(save.request, null, error instanceof RemoteClient.RemoteStatus problem ? "status-" + problem.status : "unavailable");
            if (foreground) Toast.makeText(this, status(error, 404) ? R.string.output_unavailable
                    : R.string.output_save_failed, Toast.LENGTH_SHORT).show();
            if (error instanceof SSLException || status(error, 401)) accessFailure(error);
            return;
        }
        try { workbench.result(save.request, new JSONObject().put("status", status), null); }
        catch (JSONException ignored) { /* Fixed result keys. */ }
        if ("saved".equals(status) && foreground) Toast.makeText(this, R.string.output_saved, Toast.LENGTH_SHORT).show();
    }

    private void completeRequest(RemoteClient owner, int epoch, int id, Object result, Exception error, boolean cancelled, boolean backgroundRequest) {
        inTransit--;
        if (destroyed) return;
        if (owner != client || epoch != accessEpoch || !foreground || gated) {
            workbench.result(id, null, cancelled ? "cancelled" : "unavailable");
            return;
        }
        if (error == null) workbench.result(id, result, null);
        else if (error instanceof RemoteClient.RemoteStatus status) {
            if (status.status == 401) drop(R.string.access_ended);
            workbench.result(id, null, "status-" + status.status);
        } else {
            if (error instanceof SSLException || !backgroundRequest && error instanceof IOException) accessFailure(error);
            workbench.result(id, null, "unavailable");
        }
    }

    private void accessFailure(Exception error) {
        if (error instanceof SSLException) drop(R.string.certificate_changed);
        else if (status(error, 401) || status(error, 403)) drop(R.string.access_ended);
        else {
            if (!gated) { accessEpoch++; workbench.conceal(); }
            gated = true;
            notice = R.string.lost_connection;
            present(); schedule(3500);
        }
    }

    private void drop(int reason) {
        accessEpoch++;
        generation++;
        retireClient();
        phase = Phase.IDLE;
        host = null;
        notice = reason;
        gated = false;
        workbench.conceal();
        present();
    }

    private void retireClient() {
        main.removeCallbacks(poll);
        RemoteClient previous = client;
        if (!destroyed && outputSave != null) workbench.result(outputSave.request, null, "cancelled");
        outputSave = null;
        outputDestination = null;
        outputInFlight = false;
        client = null;
        pollInFlight = false;
        if (previous != null) io.execute(() -> {
            try { previous.disconnect(); } catch (Exception ignored) { /* The Desktop grant still expires. */ }
        });
    }

    private void goBack() {
        if (scanner != null) closeScanner();
        else if (phase == Phase.PAIRING || phase == Phase.WAITING) drop(0);
        else if (phase == Phase.CONNECTED && gated) moveTaskToBack(true);
        else if (phase == Phase.CONNECTED) workbench.back();
    }

    private void present() {
        boolean ready = phase == Phase.CONNECTED && !gated && foreground;
        back.setEnabled(scanner != null || phase != Phase.IDLE);
        String view = scanner != null ? "scanning" : switch (phase) {
            case IDLE -> "pair";
            case PAIRING -> "pairing";
            case WAITING -> "pending";
            case CONNECTED -> ready ? "ready" : notice != 0 ? "offline" : "rechecking";
        };
        try {
            JSONObject state = new JSONObject().put("generation", generation).put("presentation", ++presentation)
                    .put("phase", view).put("language", "zh".equals(getResources().getConfiguration().getLocales().get(0).getLanguage()) ? "zh" : "en")
                    .put("host", host).put("notice", notice != 0 ? getString(notice) : null);
            if (ready && client != null) state.put("workbench", client.workbench).put("canSend", client.canSend)
                    .put("canControl", client.canControl).put("canAutoApprove", client.canAutoApprove)
                    .put("canSchedule", client.canSchedule).put("projectTools", client.projectTools)
                    .put("modelPicker", client.modelPicker).put("permissionPicker", client.permissionPicker);
            workbench.publish(state);
        } catch (JSONException ignored) { /* Fixed native state keys. */ }
    }

    private static boolean status(Exception error, int code) {
        return error instanceof RemoteClient.RemoteStatus status && status.status == code;
    }
}
