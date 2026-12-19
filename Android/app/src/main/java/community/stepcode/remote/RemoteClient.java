package community.stepcode.remote;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.Proxy;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Pattern;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLSocketFactory;
import org.json.JSONException;
import org.json.JSONObject;

// One Desk host and one in-memory credential, never Android's shared browser cookie jar.
final class RemoteClient {
    static final String TOKEN = "[A-Za-z0-9_-]{43}";
    static final String OLDER = "[1-9][0-9]{0,7}\\." + TOKEN;
    static final String UUID = "[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}";
    private static final String COOKIE = "__Host-dfsc-web";
    private static final Pattern SET_COOKIE = Pattern.compile(COOKIE + "=(" + TOKEN
            + "|); Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=[0-9]{1,6}");
    private static final int RESPONSE_LIMIT = 2 * 1024 * 1024;
    private static final Set<String> IMAGES = Set.of("image/png", "image/jpeg", "image/webp", "image/gif", "image/svg+xml");
    record Media(String type, byte[] bytes) {}
    private final URI origin;
    private final SSLSocketFactory sockets;
    private volatile String token, csrf;
    private volatile boolean ready;
    boolean workbench, canSend, canControl, canAutoApprove, projectTools, canSchedule, modelPicker, permissionPicker;

    RemoteClient(PairingOffer offer) throws GeneralSecurityException {
        this(offer.origin, offer.fingerprint);
    }

    RemoteClient(URI origin, byte[] fingerprint) throws GeneralSecurityException {
        this.origin = origin;
        this.sockets = PinnedPeer.sockets(fingerprint, origin.getHost());
    }

    void pair(String code, String deviceName) throws IOException, JSONException {
        if (token != null) throw new IllegalStateException("Already pairing");
        JSONObject bootstrap = request("/api/bootstrap", null);
        if (!"pair".equals(bootstrap.getString("phase")) || token == null) throw protocol();
        csrf = nonce(bootstrap);
        var offer = new JSONObject().put("code", code).put("name", deviceName).put("client", "android").put("workbench", 1);
        if (Integer.valueOf(1).equals(bootstrap.opt("androidWorkspace"))) offer.put("androidWorkspace", 1);
        JSONObject next = request("/api/pair", offer);
        if (!"pending".equals(next.getString("phase"))) throw protocol();
    }

    boolean claim() throws IOException, JSONException {
        String previous = token;
        JSONObject result = request("/api/claim", new JSONObject());
        String phase = result.getString("phase");
        if ("pending".equals(phase) && previous != null && previous.equals(token)) return false;
        if (!"ready".equals(phase) || token == null || token.equals(previous)) throw protocol();
        csrf = nonce(result);
        ready = true;
        workbench = Integer.valueOf(1).equals(result.opt("workbench"));
        canSend = Boolean.TRUE.equals(result.opt("canSend"));
        canControl = Boolean.TRUE.equals(result.opt("canControl"));
        canAutoApprove = Boolean.TRUE.equals(result.opt("canAutoApprove"));
        projectTools = Integer.valueOf(1).equals(result.opt("projectTools"));
        canSchedule = Boolean.TRUE.equals(result.opt("canSchedule"));
        modelPicker = Integer.valueOf(1).equals(result.opt("modelPicker"));
        permissionPicker = Integer.valueOf(1).equals(result.opt("permissionPicker"));
        if (!workbench && (result.has("canSend") || result.has("canControl") || result.has("canAutoApprove"))
                || canAutoApprove && !canSend || projectTools && !workbench || canSchedule && !projectTools
                || modelPicker && !(workbench && canSend)
                || permissionPicker && !(workbench && canSend && canAutoApprove)) {
            try { disconnect(); } catch (IOException | JSONException ignored) { /* Discard the grant locally either way. */ }
            throw new RemoteStatus(403);
        }
        return true;
    }

    void checkAccess() throws IOException, JSONException {
        // This verifies the current project scope as well as the device credential.
        activity();
    }

    JSONObject activity() throws IOException, JSONException {
        requireReady();
        JSONObject result = request("/api/activity", null);
        if (result.getJSONArray("sessions").length() > 250) throw protocol();
        return result;
    }

    JSONObject catalog() throws IOException, JSONException {
        requireReady();
        return request("/api/catalog", null);
    }

    JSONObject transcript(String id, String older) throws IOException, JSONException {
        requireReady();
        if (!id.matches(TOKEN) || older != null && !older.matches(OLDER)) {
            throw protocol();
        }
        return request("/api/transcript/" + id + (older == null ? "" : "/" + older), null);
    }

    JSONObject live(String id) throws IOException, JSONException {
        requireReady();
        return request(sessionPath(id) + "/live", null);
    }

    Media media(String session, String id, boolean image) throws IOException {
        return media(session, id, image, false);
    }

    void checkOutput(String session, String id) throws IOException {
        media(session, id, false, true);
    }

    private Media media(String session, String id, boolean image, boolean metadataOnly) throws IOException {
        if (!workbench || !id.matches(TOKEN)) throw protocol();
        String path = sessionPath(session) + "/media/" + id;
        String credential = token;
        if (credential == null) throw new RemoteStatus(401);
        HttpsURLConnection connection = connection(path, 10000);
        if (metadataOnly) connection.setRequestMethod("HEAD");
        connection.setRequestProperty("Cookie", COOKIE + "=" + credential);
        connection.setRequestProperty("X-DFSC-Android-Media", "1");
        connection.setRequestProperty("Accept", image ? "image/*" : "application/octet-stream");
        connection.setRequestProperty("Accept-Encoding", "identity");
        try {
            int status = connection.getResponseCode();
            if (status != 200) throw new RemoteStatus(status);
            String type = connection.getContentType();
            int length = connection.getContentLength(), limit = (image ? 4 : 16) * 1024 * 1024;
            if (type == null || !(image ? IMAGES.contains(type) : "application/octet-stream".equals(type))
                    || length < 1 || length > limit) throw protocol();
            if (metadataOnly) {
                if (!credential.equals(token)) throw new RemoteStatus(401);
                return null;
            }
            byte[] bytes = new byte[length];
            try (InputStream stream = connection.getInputStream()) {
                for (int at = 0; at < length;) {
                    int count = stream.read(bytes, at, length - at);
                    if (count <= 0) throw protocol();
                    at += count;
                }
                if (stream.read() != -1) throw protocol();
            }
            if (!credential.equals(token)) throw new RemoteStatus(401);
            return new Media(type, bytes);
        } finally {
            connection.disconnect();
        }
    }

    JSONObject inspect(String id, boolean changes) throws IOException, JSONException {
        requireReady();
        return request(sessionPath(id) + (changes ? "/changes" : "/tasks"), null, 8000, true);
    }

    JSONObject models(String id, boolean create) throws IOException, JSONException {
        requireReady();
        if (!modelPicker || !canSend) throw new RemoteStatus(403);
        return request(sendPath(id, create) + "/models", null, 12000, false);
    }

    JSONObject usage(String project) throws IOException, JSONException {
        JSONObject result = request(projectToolsPath(project) + "/usage", null, 40000, false);
        if (result.getJSONArray("days").length() != 365) throw protocol();
        return result;
    }

    JSONObject schedules(String project) throws IOException, JSONException {
        JSONObject result = request(projectToolsPath(project) + "/schedules", null, 13000, false);
        if (result.getJSONArray("tasks").length() > 100 || result.getJSONArray("hosts").length() > 8
                || result.getJSONArray("history").length() > 30) throw protocol();
        return result;
    }

    void writeSchedule(String project, JSONObject change) throws IOException, JSONException {
        if (!canSchedule) throw new RemoteStatus(403);
        if (!"saved".equals(request(projectToolsPath(project) + "/schedule-write", change,
                40000, false).getString("status"))) throw protocol();
    }

    private String projectToolsPath(String project) throws IOException {
        requireReady();
        if (!projectTools) throw new RemoteStatus(404);
        if (!project.matches(UUID)) throw protocol();
        return "/api/project/" + project;
    }

    JSONObject send(String target, boolean create, String id, String message, JSONObject options) throws IOException, JSONException {
        if (!canSend) throw new RemoteStatus(403);
        String permission = options.getString("permission");
        if (!permission.equals("ask") && !(permission.equals("approve-for-me") && canAutoApprove)
                && !(permission.equals("full-access") && permissionPicker)) throw new RemoteStatus(403);
        if (options.has("model")) {
            if (!modelPicker) throw new RemoteStatus(403);
            RemotePages.modelChoice(options.getJSONObject("model"));
        }
        if (!id.matches(UUID)) throw protocol();
        return request(sendPath(target, create) + "/send", new JSONObject()
                .put("id", id).put("message", message).put("options", options), 27000, false);
    }

    JSONObject receipt(String target, boolean create, String id) throws IOException, JSONException {
        if (!canSend) throw new RemoteStatus(403);
        if (!id.matches(UUID)) throw protocol();
        return request(sendPath(target, create) + "/send-status", new JSONObject().put("id", id));
    }

    JSONObject permission(String session, JSONObject change, boolean lookup) throws IOException, JSONException {
        if (!permissionPicker) throw new RemoteStatus(403);
        if (!change.getString("id").matches(UUID)) throw protocol();
        return request(sessionPath(session) + (lookup ? "/permission-status" : "/permission"), change);
    }

    void answerPermission(String target, boolean firstSend, JSONObject answer) throws IOException, JSONException {
        if (!permissionPicker) throw new RemoteStatus(403);
        String choice = answer.getString("choice");
        boolean token = answer.has("token");
        if (!answer.getString("id").matches(UUID) || answer.length() != (token ? 3 : 2)
                || token && !answer.getString("token").matches(TOKEN)
                || !choice.equals("cancel") && (!token || !choice.equals("session") && !choice.equals("remember")))
            throw protocol();
        if (!"submitted".equals(request(sendPath(target, firstSend) + (firstSend ? "/send-permission" : "/permission-answer"),
                answer).getString("status"))) throw protocol();
    }

    void decide(String session, String id, int option, JSONObject form) throws IOException, JSONException {
        if (!canControl || !id.matches(TOKEN)) throw protocol();
        var body = new JSONObject().put("id", id).put("option", option);
        if (form != null) body.put("form", form);
        if (!"submitted".equals(request(sessionPath(session) + "/decision", body).getString("status"))) throw protocol();
    }

    void stop(String session, String id) throws IOException, JSONException {
        if (!canControl || !id.matches(TOKEN)) throw protocol();
        if (!"stopped".equals(request(sessionPath(session) + "/interrupt", new JSONObject().put("id", id),
                11000, false).getString("status"))) throw protocol();
    }

    private String sendPath(String id, boolean create) throws IOException {
        requireReady();
        if (!create) return sessionPath(id);
        if (!id.matches(UUID)) throw protocol();
        return "/api/project/" + id;
    }

    private String sessionPath(String id) throws IOException {
        requireReady();
        if (!id.matches(TOKEN)) throw protocol();
        return "/api/transcript/" + id;
    }

    void disconnect() throws IOException, JSONException {
        try {
            if (token != null && csrf != null) request("/api/disconnect", new JSONObject());
        } finally {
            token = null;
            csrf = null;
            ready = false;
            workbench = canSend = canControl = canAutoApprove = projectTools = canSchedule = modelPicker = permissionPicker = false;
        }
    }

    private void requireReady() throws IOException {
        if (!ready || token == null) throw new RemoteStatus(401);
    }

    private JSONObject request(String path, JSONObject body) throws IOException, JSONException {
        return request(path, body, 8000, false);
    }

    private HttpsURLConnection connection(String path, int timeout) throws IOException {
        HttpsURLConnection connection = (HttpsURLConnection) origin.resolve(path).toURL().openConnection(Proxy.NO_PROXY);
        connection.setSSLSocketFactory(sockets);
        connection.setInstanceFollowRedirects(false);
        connection.setConnectTimeout(4000);
        connection.setReadTimeout(timeout);
        connection.setUseCaches(false);
        return connection;
    }

    private JSONObject request(String path, JSONObject body, int timeout, boolean nullable) throws IOException, JSONException {
        HttpsURLConnection connection = connection(path, timeout);
        connection.setRequestProperty("Accept", "application/json");
        if (workbench && body == null && path.startsWith("/api/transcript/"))
            connection.setRequestProperty("X-DFSC-Android-Media", "1");
        String credential = token, nonce = csrf;
        if (credential != null) connection.setRequestProperty("Cookie", COOKIE + "=" + credential);
        try {
            if (body != null) {
                if (nonce == null) throw protocol();
                byte[] bytes = body.toString().getBytes(StandardCharsets.UTF_8);
                connection.setRequestMethod("POST");
                connection.setDoOutput(true);
                connection.setFixedLengthStreamingMode(bytes.length);
                connection.setRequestProperty("Content-Type", "application/json");
                connection.setRequestProperty("Origin", origin.toString());
                connection.setRequestProperty("X-DFSC-CSRF", nonce);
                try (var stream = connection.getOutputStream()) { stream.write(bytes); }
            }
            int status = connection.getResponseCode();
            if (status != 200) throw new RemoteStatus(status);
            String type = connection.getContentType();
            if (type == null || !type.split(";", 2)[0].trim().toLowerCase(Locale.ROOT).equals("application/json")
                    || connection.getContentLength() > RESPONSE_LIMIT) throw protocol();
            JSONObject result;
            try (InputStream stream = connection.getInputStream()) {
                ByteArrayOutputStream bytes = new ByteArrayOutputStream();
                byte[] buffer = new byte[8192];
                for (int n; (n = stream.read(buffer)) != -1; ) {
                    if (bytes.size() + n > RESPONSE_LIMIT) throw protocol();
                    bytes.write(buffer, 0, n);
                }
                String json = new String(bytes.toByteArray(), StandardCharsets.UTF_8);
                result = nullable && json.equals("null") ? null : new JSONObject(json);
            }
            String setCookie = null;
            for (var header : connection.getHeaderFields().entrySet()) {
                if (!"Set-Cookie".equalsIgnoreCase(header.getKey())) continue;
                if (setCookie != null || header.getValue().size() != 1) throw protocol();
                setCookie = header.getValue().get(0);
            }
            if (setCookie != null) {
                var match = SET_COOKIE.matcher(setCookie);
                if (!match.matches()) throw protocol();
                token = match.group(1).isEmpty() ? null : match.group(1);
            }
            return result;
        } finally {
            connection.disconnect();
        }
    }

    private static String nonce(JSONObject value) throws IOException, JSONException {
        String valueCsrf = value.getString("csrf");
        if (!valueCsrf.matches(TOKEN)) throw protocol();
        return valueCsrf;
    }

    private static IOException protocol() { return new IOException("Invalid DFSC Remote response"); }

    static final class RemoteStatus extends IOException {
        final int status;
        RemoteStatus(int status) {
            super("DFSC Remote status " + status);
            this.status = status;
        }
    }
}
