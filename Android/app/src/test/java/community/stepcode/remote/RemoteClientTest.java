package community.stepcode.remote;

import static org.junit.Assert.*;
import java.io.IOException;
import java.net.InetAddress;
import java.net.URI;
import java.security.MessageDigest;
import java.util.Collections;
import javax.net.ssl.SSLException;
import javax.net.ssl.SSLSocketFactory;
import okhttp3.mockwebserver.Dispatcher;
import okhttp3.mockwebserver.MockResponse;
import okhttp3.mockwebserver.MockWebServer;
import okhttp3.mockwebserver.RecordedRequest;
import okhttp3.tls.HandshakeCertificates;
import okhttp3.tls.HeldCertificate;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import org.junit.BeforeClass;
import org.junit.Test;

public final class RemoteClientTest {
    private static final String PRE = repeat('a'), DEVICE = repeat('b'), INITIAL_CSRF = repeat('c'), DEVICE_CSRF = repeat('d');
    private static final String SESSION = repeat('e'), ID = "ddb455e9-0185-4dfd-8000-ba168a7cb211";
    private static final String IMAGE = repeat('i'), OUTPUT = repeat('o'), LARGE = repeat('l'), CHUNKED = repeat('k');
    private static final String ANNOTATION = "Keep this in the answer.\nCheck both cases.";
    private static Identity valid, wrongAddress, expired;
    private record Identity(SSLSocketFactory sockets, byte[] pin) {}

    @BeforeClass public static void issueLeafs() throws Exception {
        valid = issue("127.0.0.1", false);
        wrongAddress = issue("127.0.0.2", false);
        expired = issue("127.0.0.1", true);
    }

    @Test public void verifiesPinAndLeafIdentityBeforeAnyHttpRequest() throws Exception {
        byte[] wrongPin = valid.pin().clone();
        wrongPin[0] ^= 1;
        rejectsBeforeHttp(valid, wrongPin);
        rejectsBeforeHttp(wrongAddress, wrongAddress.pin());
        rejectsBeforeHttp(expired, expired.pin());
    }

    @Test public void pairsClaimsReadsScopedPagesAndRejectsRevocation() throws Exception {
        try (Server server = new Server(valid)) {
            RemoteClient client = new RemoteClient(server.origin, valid.pin());
            assertThrows(RemoteClient.RemoteStatus.class, client::catalog);
            client.pair("123456", "DFSC Android");
            assertFalse(client.claim());
            assertEquals(3, server.socket.getRequestCount());
            assertThrows(RemoteClient.RemoteStatus.class, client::catalog);
            server.approved = true;
            assertTrue(client.claim());
            var catalog = RemotePages.catalog(client.catalog());
            var session = catalog.sessions().get(0);
            assertEquals("Allowed", catalog.projects().get(0).name());
            assertEquals(ID, session.project());
            assertEquals("Answer", RemotePages.transcript(client.transcript(session.id(), null))
                    .messages().get(0).parts().get(0).text());
            client.checkAccess();
            server.revoked = true;
            assertEquals(401, assertThrows(RemoteClient.RemoteStatus.class, client::checkAccess).status);
            assertEquals(401, assertThrows(RemoteClient.RemoteStatus.class, client::catalog).status);
            client.disconnect();
            assertThrows(RemoteClient.RemoteStatus.class, client::catalog);
        }
    }

    @Test public void neverFollowsPairingRedirects() throws Exception {
        try (Server server = new Server(valid)) {
            server.redirect = true;
            RemoteClient client = new RemoteClient(server.origin, valid.pin());
            assertEquals(307, assertThrows(RemoteClient.RemoteStatus.class, () -> client.pair("123456", "DFSC Android")).status);
            assertEquals("Must not resend code to the redirected path", 2, server.socket.getRequestCount());
        }
    }

    @Test public void readsMediaWithExactTypeAndLengthAndRechecksAccessAfterOutputMetadata() throws Exception {
        try (Server server = new Server(valid)) {
            server.approved = server.workbench = true;
            var client = new RemoteClient(server.origin, valid.pin());
            client.pair("123456", "DFSC Android");
            assertTrue(client.claim());
            int afterClaim = server.socket.getRequestCount();
            assertThrows(IOException.class, () -> client.media(SESSION, "invalid-handle", true));
            assertEquals(afterClaim, server.socket.getRequestCount());

            var image = client.media(SESSION, IMAGE, true);
            assertEquals("image/svg+xml", image.type());
            assertEquals("<svg/>", new String(image.bytes(), java.nio.charset.StandardCharsets.UTF_8));
            assertThrows(IOException.class, () -> client.media(SESSION, OUTPUT, true));
            assertThrows(IOException.class, () -> client.media(SESSION, IMAGE, false));
            assertThrows(IOException.class, () -> client.media(SESSION, CHUNKED, true));
            assertThrows(IOException.class, () -> client.checkOutput(SESSION, LARGE));

            assertEquals(404, assertThrows(RemoteClient.RemoteStatus.class,
                    () -> client.checkOutput(SESSION, IMAGE)).status);
            client.checkOutput(SESSION, OUTPUT);
            assertEquals("HEAD", server.mediaRequest.getMethod());
            assertEquals("application/octet-stream", server.mediaRequest.getHeader("Accept"));
            assertEquals("identity", server.mediaRequest.getHeader("Accept-Encoding"));
            assertEquals("1", server.mediaRequest.getHeader("X-DFSC-Android-Media"));
            assertArrayEquals(new byte[]{0, -1, 42}, client.media(SESSION, OUTPUT, false).bytes());
            assertEquals("GET", server.mediaRequest.getMethod());
            client.checkOutput(SESSION, OUTPUT);
            server.revoked = true;
            assertEquals(401, assertThrows(RemoteClient.RemoteStatus.class,
                    () -> client.checkOutput(SESSION, OUTPUT)).status);
            assertEquals(401, assertThrows(RemoteClient.RemoteStatus.class,
                    () -> client.media(SESSION, OUTPUT, false)).status);
            assertEquals(401, assertThrows(RemoteClient.RemoteStatus.class,
                    () -> client.media(SESSION, IMAGE, true)).status);
        }
    }

    @Test public void requestsWorkspacePairingOnlyFromSupportingHostsAndAcceptsMoreThanTwentyProjects() throws Exception {
        try (Server server = new Server(valid)) {
            server.workspacePairing = true;
            server.workbench = server.writeGrant = server.controlGrant = server.projectTools = server.scheduleGrant = true;
            var client = new RemoteClient(server.origin, valid.pin());
            client.pair("123456", "DFSC Android");
            assertEquals(1, server.pairOffer.optInt("androidWorkspace"));
            assertFalse(client.claim());
            server.approved = true;
            assertTrue(client.claim());
            assertTrue(client.canSend && client.canControl && client.canSchedule);
            var catalog = RemotePages.catalog(client.catalog());
            assertEquals(25, catalog.projects().size());
            assertEquals(ID, catalog.sessions().get(0).project());
        }
        try (Server old = new Server(valid)) {
            new RemoteClient(old.origin, valid.pin()).pair("123456", "DFSC Android");
            assertFalse(old.pairOffer.has("androidWorkspace"));
        }
    }

    @Test public void rejectsAnUnexpectedWriteGrant() throws Exception {
        try (Server server = new Server(valid)) {
            server.approved = true;
            server.writeGrant = true;
            RemoteClient client = new RemoteClient(server.origin, valid.pin());
            client.pair("123456", "DFSC Android");
            assertThrows(IOException.class, client::claim);
            assertTrue(server.revoked);
            assertThrows(RemoteClient.RemoteStatus.class, client::catalog);
        }
    }

    @Test public void mobileChecksAReceiptWithoutResendingAndSeparatesDecisions() throws Exception {
        try (Server server = new Server(valid)) {
            server.approved = server.workbench = server.writeGrant = server.controlGrant = true;
            RemoteClient client = new RemoteClient(server.origin, valid.pin());
            client.pair("123456", "DFSC Android");
            assertTrue(client.claim());
            assertTrue(client.workbench && client.canSend && client.canControl);
            assertFalse(client.canAutoApprove);
            var target = new JSONObject().put("sessionId", SESSION);
            var quote = new JSONObject().put("role", "assistant").put("text", "Use this excerpt").put("annotation", ANNOTATION);
            var options = new JSONObject().put("permission", "ask").put("mode", "goal").put("expectedPlan", false)
                    .put("quotes", new JSONArray().put(quote));
            var request = new JSONObject().put("target", target).put("id", ID).put("message", "A fixture request").put("options", options);
            assertEquals(503, assertThrows(RemoteClient.RemoteStatus.class,
                    () -> RemoteWorkbenchRequests.readOrWrite(client, "send", request)).status);
            assertEquals("goal", server.writeBody.getJSONObject("options").getString("mode"));
            assertFalse(server.writeBody.getJSONObject("options").getBoolean("expectedPlan"));
            var observed = server.writeBody.getJSONObject("options").getJSONArray("quotes").getJSONObject(0);
            assertEquals("Use this excerpt", observed.getString("text"));
            assertEquals(ANNOTATION, observed.getString("annotation"));
            assertEquals(403, assertThrows(RemoteClient.RemoteStatus.class,
                    () -> RemoteWorkbenchRequests.readOrWrite(client, "send", request.put("options", options.put("permission", "full-access")))).status);
            assertEquals("accepted", RemotePages.receipt((JSONObject) RemoteWorkbenchRequests.readOrWrite(client, "receipt",
                    new JSONObject().put("target", target).put("id", ID))).status());
            assertEquals(1, server.sends);

            var live = RemotePages.live(client.live(SESSION));
            assertEquals("question-permission", live.decisions().get(0).kind());
            assertEquals("question", live.decisions().get(1).kind());
            assertEquals("Use this excerpt", live.transcript().messages().get(0).quotes().get(0).text());
            assertEquals(ANNOTATION, live.transcript().messages().get(0).quotes().get(0).annotation());
            client.decide(SESSION, live.decisions().get(1).id(), 0, new JSONObject().put("q0", "1"));
            assertEquals("1", server.responseForm.getString("q0"));
            client.stop(SESSION, live.stop());
            server.revoked = true;
            assertEquals(401, assertThrows(RemoteClient.RemoteStatus.class, () -> client.live(SESSION)).status);
            assertEquals(401, assertThrows(RemoteClient.RemoteStatus.class, () -> client.receipt(SESSION, false, ID)).status);
        }
    }

    @Test public void modelPickerReadsAndSendsToTheExactChatOrProjectWithoutChangingReceipts() throws Exception {
        for (boolean picker : new boolean[]{false, true}) try (Server server = new Server(valid)) {
            server.approved = server.workbench = server.writeGrant = true;
            server.modelPicker = picker;
            var client = new RemoteClient(server.origin, valid.pin());
            client.pair("123456", "DFSC Android");
            assertTrue(client.claim());
            assertEquals(picker, client.modelPicker);
            for (boolean create : new boolean[]{false, true}) {
                var target = new JSONObject().put(create ? "projectId" : "sessionId", create ? ID : SESSION);
                var model = new JSONObject().put("id", "model-b").put("provider", "fixture").put("thinkingLevel", "high");
                var options = new JSONObject().put("expectedPlan", false).put("permission", "ask");
                var send = new JSONObject().put("target", target).put("id", ID).put("message", "Select on phone").put("options", options);
                int httpCount = server.socket.getRequestCount();
                if (picker) {
                    var models = (JSONObject) RemoteWorkbenchRequests.readOrWrite(client, "models", target);
                    assertEquals("model-b", models.getJSONArray("models").getJSONObject(0).getString("id"));
                    assertEquals(create ? "/api/project/" + ID + "/models" : "/api/transcript/" + SESSION + "/models", server.modelPath);
                    options.put("model", model);
                } else {
                    assertEquals(403, assertThrows(RemoteClient.RemoteStatus.class,
                            () -> RemoteWorkbenchRequests.readOrWrite(client, "models", target)).status);
                    options.put("model", model);
                    assertEquals(403, assertThrows(RemoteClient.RemoteStatus.class,
                            () -> RemoteWorkbenchRequests.readOrWrite(client, "send", send)).status);
                    assertEquals(httpCount, server.socket.getRequestCount());
                    options.remove("model");
                }
                assertEquals(503, assertThrows(RemoteClient.RemoteStatus.class,
                        () -> RemoteWorkbenchRequests.readOrWrite(client, "send", send)).status);
                assertEquals(create ? "/api/project/" + ID + "/send" : "/api/transcript/" + SESSION + "/send", server.writePath);
                var observed = server.writeBody.getJSONObject("options");
                assertEquals(picker ? 3 : 2, observed.length());
                assertFalse(observed.getBoolean("expectedPlan"));
                assertEquals("ask", observed.getString("permission"));
                if (picker) {
                    var observedModel = observed.getJSONObject("model");
                    assertEquals(3, observedModel.length());
                    assertEquals("fixture", observedModel.getString("provider"));
                    assertEquals("model-b", observedModel.getString("id"));
                    assertEquals("high", observedModel.getString("thinkingLevel"));
                } else assertFalse(observed.has("model"));
                var receipt = (JSONObject) RemoteWorkbenchRequests.readOrWrite(client, "receipt",
                        new JSONObject().put("target", target).put("id", ID));
                assertEquals("accepted", receipt.getString("status"));
            }
            assertEquals(2, server.sends);
            client.disconnect();
            assertFalse(client.modelPicker);
        }
        try (Server server = new Server(valid)) {
            server.approved = server.workbench = server.modelPicker = true;
            var client = new RemoteClient(server.origin, valid.pin());
            client.pair("123456", "DFSC Android");
            assertEquals(403, assertThrows(RemoteClient.RemoteStatus.class, client::claim).status);
            assertTrue(server.revoked);
            assertFalse(client.modelPicker);
        }
        assertEquals("model-unavailable", RemotePages.receipt(new JSONObject().put("status", "model-unavailable")).status());
    }

    @Test public void workbenchOnlyServesPackagedResourcesAndNoExtraOperations() {
        String host = "appassets.androidplatform.net";
        assertEquals("index.html", RemoteWorkbenchView.assetName(true, "https", host, "/index.html", null));
        assertEquals("assets/KaTeX_Main-Regular-B22Nviop.woff2",
                RemoteWorkbenchView.assetName(true, "https", host, "/assets/KaTeX_Main-Regular-B22Nviop.woff2", null));
        for (String name : new String[]{"mermaid.core-test.js", "mermaid-parser.core-test.js", "rough.esm-test.js"}) {
            assertEquals("assets/" + name, RemoteWorkbenchView.assetName(true, "https", host, "/assets/" + name, null));
        }
        assertNull(RemoteWorkbenchView.assetName(true, "http", host, "/index.html", null));
        assertNull(RemoteWorkbenchView.assetName(true, "https", "192.168.0.2", "/index.html", null));
        assertNull(RemoteWorkbenchView.assetName(false, "https", host, "/index.html", null));
        assertNull(RemoteWorkbenchView.assetName(true, "https", host, "/index.html", "sessionId=fixture"));
        for (String path : new String[]{"/api/catalog", "/assets/%2e%2e/index.html", "/assets/../index.html",
                "/assets/mermaid..core.js", "/assets/core.js.map", "/assets/model.json"}) {
            assertNull(RemoteWorkbenchView.assetName(true, "https", host, path, null));
        }
        assertTrue(RemoteWorkbenchRequests.supports("transcript", false));
        assertFalse(RemoteWorkbenchRequests.supports("send", false));
        assertFalse(RemoteWorkbenchRequests.supports("image", false));
        assertFalse(RemoteWorkbenchRequests.supports("saveOutput", false));
        assertTrue(RemoteWorkbenchRequests.supports("image", true));
        assertTrue(RemoteWorkbenchRequests.supports("saveOutput", true));
        assertTrue(RemoteWorkbenchRequests.supports("send", true));
        assertFalse(RemoteWorkbenchRequests.supports("settings", true));
    }

    @Test public void permitsOnlyBoundedDataImageTypesInTheWorkbench() {
        for (String type : new String[]{"png", "jpeg", "webp", "gif", "svg+xml"}) {
            assertTrue(RemoteWorkbenchView.inlineImage("data:image/" + type + ";base64,QUJD"));
        }
        assertTrue(RemoteWorkbenchView.inlineImage("data:image/svg+xml;charset=utf-8,%3Csvg%2F%3E"));
        for (String url : new String[]{"data:text/html;base64,QUJD", "data:image/bmp;base64,QUJD",
                "https://example.invalid/image.png", "file:///image.svg", "blob:https://appassets.androidplatform.net/1",
                "data:image/png;base64," + "A".repeat(6_000_000)}) {
            assertFalse(RemoteWorkbenchView.inlineImage(url));
        }
    }

    @Test public void negotiatedPermissionPickerUsesSeparateEditAnswerAndReceiptRoutes() throws Exception {
        for (boolean picker : new boolean[]{false, true}) try (Server server = new Server(valid)) {
            server.approved = server.workbench = server.writeGrant = server.autoGrant = true;
            server.workspacePairing = server.permissionPicker = picker;
            var client = new RemoteClient(server.origin, valid.pin());
            client.pair("123456", "DFSC Android");
            assertTrue(client.claim());
            assertEquals(picker, client.permissionPicker);
            var session = new JSONObject().put("sessionId", SESSION);
            var project = new JSONObject().put("projectId", ID);
            var edit = new JSONObject(session.toString()).put("edit", new JSONObject().put("id", ID)
                    .put("expected", "ask").put("preset", "full-access"));
            var lookup = new JSONObject(session.toString()).put("edit", new JSONObject().put("id", ID));
            var answer = new JSONObject().put("id", ID).put("token", repeat('f')).put("choice", "session");
            var answerInput = new JSONObject().put("target", session).put("answer", answer);
            var options = new JSONObject().put("expectedPlan", false).put("permission", "full-access");
            var send = new JSONObject().put("target", project).put("id", ID).put("message", "First message").put("options", options);
            if (picker) {
                assertEquals("pending", ((JSONObject) RemoteWorkbenchRequests.readOrWrite(client, "permission", edit)).getString("status"));
                assertEquals("/api/transcript/" + SESSION + "/permission", server.permissionPath);
                assertEquals("full-access", server.permissionBody.getString("preset"));
                assertNull(RemoteWorkbenchRequests.readOrWrite(client, "permissionAnswer", answerInput));
                assertEquals("/api/transcript/" + SESSION + "/permission-answer", server.permissionPath);
                assertEquals(repeat('f'), server.permissionBody.getString("token"));
                assertEquals("applied", ((JSONObject) RemoteWorkbenchRequests.readOrWrite(client, "permissionStatus", lookup)).getString("status"));
                assertEquals("/api/transcript/" + SESSION + "/permission-status", server.permissionPath);
                assertEquals(503, assertThrows(RemoteClient.RemoteStatus.class,
                        () -> RemoteWorkbenchRequests.readOrWrite(client, "send", send)).status);
                assertEquals("full-access", server.writeBody.getJSONObject("options").getString("permission"));
                assertNull(RemoteWorkbenchRequests.readOrWrite(client, "permissionAnswer", answerInput.put("target", project)));
                assertEquals("/api/project/" + ID + "/send-permission", server.permissionPath);
                assertEquals("accepted", ((JSONObject) RemoteWorkbenchRequests.readOrWrite(client, "receipt",
                        new JSONObject().put("target", project).put("id", ID))).getString("status"));
                assertEquals(1, server.sends);
            } else {
                int requests = server.socket.getRequestCount();
                assertEquals(403, assertThrows(RemoteClient.RemoteStatus.class,
                        () -> RemoteWorkbenchRequests.readOrWrite(client, "permission", edit)).status);
                assertEquals(403, assertThrows(RemoteClient.RemoteStatus.class,
                        () -> RemoteWorkbenchRequests.readOrWrite(client, "permissionStatus", lookup)).status);
                assertEquals(403, assertThrows(RemoteClient.RemoteStatus.class,
                        () -> RemoteWorkbenchRequests.readOrWrite(client, "permissionAnswer", answerInput)).status);
                assertEquals(403, assertThrows(RemoteClient.RemoteStatus.class,
                        () -> RemoteWorkbenchRequests.readOrWrite(client, "send", send)).status);
                assertEquals(requests, server.socket.getRequestCount());
            }
            client.disconnect();
            assertFalse(client.permissionPicker);
        }
    }

    @Test public void onlyTokenlessCancellationCanBeForwardedFromAHiddenWorkbench() throws Exception {
        var answer = new JSONObject().put("id", ID).put("choice", "cancel");
        var input = new JSONObject().put("answer", answer);
        assertTrue(RemoteWorkbenchRequests.cancelPermission("permissionAnswer", input));
        assertFalse(RemoteWorkbenchRequests.cancelPermission("send", input));
        assertFalse(RemoteWorkbenchRequests.cancelPermission("permissionAnswer", input.put("answer", answer.put("token", repeat('f')))));
        answer.remove("token");
        assertFalse(RemoteWorkbenchRequests.cancelPermission("permissionAnswer", input.put("answer", answer.put("choice", "remember"))));
    }

    @Test public void projectToolsNegotiateReadAndScheduleWriteSeparately() throws Exception {
        var input = new JSONObject().put("projectId", ID);
        var change = new JSONObject().put("kind", "delete").put("requestId", ID)
                .put("task", repeat('f')).put("revision", repeat('g'));
        input.put("change", change);
        try (Server server = new Server(valid)) {
            server.approved = server.workbench = server.projectTools = true;
            RemoteClient client = new RemoteClient(server.origin, valid.pin());
            client.pair("123456", "DFSC Android");
            assertTrue(client.claim());
            assertTrue(client.projectTools);
            assertFalse(client.canSchedule);
            assertEquals(365, ((JSONObject) RemoteWorkbenchRequests.readOrWrite(client, "usage", input)).getJSONArray("days").length());
            assertEquals(0, ((JSONObject) RemoteWorkbenchRequests.readOrWrite(client, "schedules", input)).getJSONArray("tasks").length());
            int reads = server.socket.getRequestCount();
            assertThrows(IOException.class, () -> client.usage("../catalog"));
            assertEquals(403, assertThrows(RemoteClient.RemoteStatus.class,
                    () -> RemoteWorkbenchRequests.readOrWrite(client, "scheduleWrite", input)).status);
            assertEquals(reads, server.socket.getRequestCount());
        }
        try (Server server = new Server(valid)) {
            server.approved = server.workbench = server.projectTools = server.scheduleGrant = true;
            RemoteClient client = new RemoteClient(server.origin, valid.pin());
            client.pair("123456", "DFSC Android");
            assertTrue(client.claim());
            assertTrue(client.canSchedule);
            assertFalse(client.canSend);
            assertNull(RemoteWorkbenchRequests.readOrWrite(client, "scheduleWrite", input));
            assertEquals(change.toString(), server.scheduleBody.toString());
            server.revoked = true;
            assertEquals(401, assertThrows(RemoteClient.RemoteStatus.class, () -> client.usage(ID)).status);
        }
        try (Server server = new Server(valid)) {
            server.approved = server.workbench = server.scheduleGrant = true;
            RemoteClient client = new RemoteClient(server.origin, valid.pin());
            client.pair("123456", "DFSC Android");
            assertThrows(RemoteClient.RemoteStatus.class, client::claim);
            assertTrue(server.revoked);
        }
    }

    private static void rejectsBeforeHttp(Identity identity, byte[] pin) throws Exception {
        try (Server server = new Server(identity)) {
            RemoteClient client = new RemoteClient(server.origin, pin);
            assertThrows(SSLException.class, () -> client.pair("123456", "DFSC Android"));
            assertEquals(0, server.socket.getRequestCount());
        }
    }

    private static Identity issue(String address, boolean expired) throws Exception {
        long now = System.currentTimeMillis();
        var leaf = new HeldCertificate.Builder().commonName("Isolated DFSC test").addSubjectAlternativeName(address)
                .validityInterval(now - 86_400_000, now + (expired ? -3_600_000 : 86_400_000)).build();
        var tls = new HandshakeCertificates.Builder().heldCertificate(leaf).build();
        return new Identity(tls.sslSocketFactory(), MessageDigest.getInstance("SHA-256").digest(leaf.certificate().getEncoded()));
    }

    private static String repeat(char c) {
        return String.join("", Collections.nCopies(43, Character.toString(c)));
    }

    private static final class Server implements AutoCloseable {
        final MockWebServer socket = new MockWebServer();
        final URI origin;
        volatile boolean approved, revoked, redirect, workbench, writeGrant, controlGrant, autoGrant, projectTools, scheduleGrant, workspacePairing, modelPicker, permissionPicker;
        volatile int sends;
        volatile JSONObject writeBody, responseForm, scheduleBody, pairOffer, permissionBody;
        volatile String writePath, modelPath, permissionPath;
        volatile RecordedRequest mediaRequest;

        Server(Identity identity) throws IOException {
            socket.useHttps(identity.sockets(), false);
            socket.setDispatcher(new Dispatcher() {
                @Override public MockResponse dispatch(RecordedRequest request) {
                    try { return route(request); }
                    catch (JSONException error) { return reply(400, new JSONObject()); }
                }
            });
            socket.start(InetAddress.getByName("127.0.0.1"), 0);
            origin = URI.create("https://127.0.0.1:" + socket.getPort());
        }

        private MockResponse route(RecordedRequest request) throws JSONException {
            String path = request.getPath();
            if (path.equals("/api/bootstrap")) {
                var bootstrap = new JSONObject().put("phase", "pair").put("csrf", INITIAL_CSRF);
                if (workspacePairing) bootstrap.put("androidWorkspace", 1);
                return cookie(reply(200, bootstrap), PRE, 300);
            }
            String token = request.getHeader("Cookie");
            boolean device = cookieValue(DEVICE).equals(token);
            boolean pre = cookieValue(PRE).equals(token);
            if (request.getMethod().equals("POST") && (!origin.toString().equals(request.getHeader("Origin"))
                    || !(device ? DEVICE_CSRF : INITIAL_CSRF).equals(request.getHeader("X-DFSC-CSRF")))) {
                return reply(403, new JSONObject());
            }
            switch (path) {
                case "/api/pair": {
                    JSONObject body = new JSONObject(request.getBody().readUtf8());
                    if (!pre || !body.getString("code").equals("123456") || !body.getString("client").equals("android")) {
                        return reply(403, new JSONObject());
                    }
                    if (workbench && body.getInt("workbench") != 1) return reply(400, new JSONObject());
                    if (workspacePairing != (body.optInt("androidWorkspace") == 1)) return reply(400, new JSONObject());
                    pairOffer = body;
                    if (redirect) return reply(307, new JSONObject()).setHeader("Location", origin.resolve("/unexpected"));
                    return reply(200, new JSONObject().put("phase", "pending"));
                }
                case "/api/claim": {
                    if (!pre) return reply(403, new JSONObject());
                    if (!approved) return reply(200, new JSONObject().put("phase", "pending"));
                    JSONObject body = new JSONObject().put("phase", "ready").put("csrf", DEVICE_CSRF);
                    if (workbench) body.put("workbench", 1);
                    if (writeGrant) body.put("canSend", true);
                    if (controlGrant) body.put("canControl", true);
                    if (autoGrant) body.put("canAutoApprove", true);
                    if (projectTools) body.put("projectTools", 1);
                    if (scheduleGrant) body.put("canSchedule", true);
                    if (modelPicker) body.put("modelPicker", 1);
                    if (permissionPicker) body.put("permissionPicker", 1);
                    return cookie(reply(200, body), DEVICE, 28800);
                }
                case "/api/disconnect":
                    revoked = true;
                    return cookie(reply(200, new JSONObject().put("phase", "pair")), "", 0);
                default:
                    if (!device || revoked) return errorReply(request, 401);
            }
            if (path.equals("/api/catalog")) {
                var projects = new JSONArray().put(new JSONObject().put("id", ID).put("name", "Allowed"));
                if (workspacePairing) for (int i = 1; i < 25; i++) {
                    projects.put(new JSONObject().put("id", new java.util.UUID(0, i).toString()).put("name", "Project " + i));
                }
                return reply(200, new JSONObject().put("projects", projects)
                        .put("sessions", new JSONArray().put(new JSONObject().put("id", SESSION).put("projectId", ID).put("name", "Fixture")))
                        .put("truncated", false));
            }
            if (path.equals("/api/activity")) return reply(200, new JSONObject().put("sessions", new JSONArray()));
            if (path.equals("/api/project/" + ID + "/usage")) {
                var days = new JSONArray();
                for (int i = 0; i < 365; i++) days.put(new JSONObject());
                return reply(200, new JSONObject().put("days", days));
            }
            if (path.equals("/api/project/" + ID + "/schedules")) {
                return reply(200, new JSONObject().put("tasks", new JSONArray()).put("hosts", new JSONArray()).put("history", new JSONArray()));
            }
            if (path.equals("/api/project/" + ID + "/schedule-write")) {
                if (!scheduleGrant) return reply(403, new JSONObject());
                scheduleBody = new JSONObject(request.getBody().readUtf8());
                return reply(200, new JSONObject().put("status", "saved"));
            }
            if (path.equals("/api/transcript/" + SESSION)) {
                return reply(200, new JSONObject().put("messages", new JSONArray().put(new JSONObject().put("position", 1)
                        .put("role", "assistant").put("text", "Answer").put("truncated", false))));
            }
            String media = "/api/transcript/" + SESSION + "/media/";
            if (path.startsWith(media)) {
                mediaRequest = request;
                if (!workbench || !"1".equals(request.getHeader("X-DFSC-Android-Media"))) return errorReply(request, 403);
                String id = path.substring(media.length());
                boolean head = "HEAD".equals(request.getMethod());
                if (IMAGE.equals(id) && !head) return new MockResponse().setHeader("Content-Type", "image/svg+xml").setBody("<svg/>");
                if (OUTPUT.equals(id)) {
                    var response = new MockResponse().setHeader("Content-Type", "application/octet-stream");
                    return head ? response.setHeader("Content-Length", 3)
                            : response.setBody(new okio.Buffer().write(new byte[]{0, -1, 42}));
                }
                if (LARGE.equals(id) && head) return new MockResponse().setHeader("Content-Type", "application/octet-stream")
                        .setHeader("Content-Length", 16 * 1024 * 1024 + 1);
                if (CHUNKED.equals(id) && !head) return new MockResponse().setHeader("Content-Type", "image/png").setChunkedBody("PNG", 3);
                return errorReply(request, 404);
            }
            if (path.equals("/api/transcript/" + SESSION + "/models") || path.equals("/api/project/" + ID + "/models")) {
                modelPath = path;
                var choice = new JSONObject().put("provider", "fixture").put("id", "model-b");
                var model = new JSONObject(choice.toString()).put("name", "Model B")
                        .put("thinkingLevels", new JSONArray().put("low").put("high")).put("contextWindow", 32000);
                return reply(200, new JSONObject().put("models", new JSONArray().put(model))
                        .put("current", choice.put("thinkingLevel", "low")));
            }
            if (path.equals("/api/transcript/" + SESSION + "/permission") || path.equals("/api/transcript/" + SESSION + "/permission-status")
                    || path.equals("/api/transcript/" + SESSION + "/permission-answer") || path.equals("/api/project/" + ID + "/send-permission")) {
                if (!permissionPicker) return reply(403, new JSONObject());
                permissionPath = path;
                permissionBody = new JSONObject(request.getBody().readUtf8());
                if (path.endsWith("/permission"))
                    return reply(200, new JSONObject().put("status", "pending")
                            .put("confirmation", new JSONObject().put("token", repeat('f')).put("remainingMs", 120000)));
                return reply(200, new JSONObject().put("status", path.endsWith("/permission-status") ? "applied" : "submitted"));
            }
            if (path.equals("/api/transcript/" + SESSION + "/send") || path.equals("/api/project/" + ID + "/send")) {
                writePath = path;
                writeBody = new JSONObject(request.getBody().readUtf8());
                sends++;
                return reply(503, new JSONObject());
            }
            if (path.equals("/api/transcript/" + SESSION + "/send-status") || path.equals("/api/project/" + ID + "/send-status")) {
                assertEquals(writePath + "-status", path);
                JSONObject body = new JSONObject(request.getBody().readUtf8());
                assertEquals(1, body.length());
                assertEquals(writeBody.getString("id"), body.getString("id"));
                return reply(200, new JSONObject().put("status", "accepted"));
            }
            if (path.equals("/api/transcript/" + SESSION + "/live")) {
                JSONObject permission = new JSONObject().put("id", repeat('f')).put("kind", "question-permission")
                        .put("title", "Allow question").put("text", "Permission").put("options", new JSONArray().put("Yes"));
                JSONObject question = new JSONObject().put("id", repeat('g')).put("kind", "question")
                        .put("title", "Question").put("text", "").put("options", new JSONArray().put("Submit"))
                        .put("form", new JSONArray().put(new JSONObject().put("text", "Which?")
                                .put("options", new JSONArray().put("A").put("B")).put("custom", false)));
                JSONObject quote = new JSONObject().put("role", "assistant").put("text", "Use this excerpt").put("annotation", ANNOTATION);
                JSONObject message = new JSONObject().put("position", 0).put("role", "user").put("text", "A fixture request")
                        .put("truncated", false).put("quotes", new JSONArray().put(quote));
                return reply(200, new JSONObject().put("ready", false).put("running", true).put("plan", false)
                        .put("permission", "ask").put("transcript", new JSONObject().put("messages", new JSONArray().put(message)))
                        .put("controls", new JSONObject().put("stop", repeat('h')).put("localOnly", false)
                                .put("decisions", new JSONArray().put(permission).put(question))));
            }
            if (path.equals("/api/transcript/" + SESSION + "/decision")) {
                JSONObject body = new JSONObject(request.getBody().readUtf8());
                assertEquals(repeat('g'), body.getString("id"));
                responseForm = body.getJSONObject("form");
                return reply(200, new JSONObject().put("status", "submitted"));
            }
            if (path.equals("/api/transcript/" + SESSION + "/interrupt")) {
                assertEquals(repeat('h'), new JSONObject(request.getBody().readUtf8()).getString("id"));
                return reply(200, new JSONObject().put("status", "stopped"));
            }
            return reply(404, new JSONObject());
        }

        private static String cookieValue(String token) { return "__Host-dfsc-web=" + token; }

        private static MockResponse cookie(MockResponse response, String token, int seconds) {
            return response.setHeader("Set-Cookie", cookieValue(token) + "; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=" + seconds);
        }

        private static MockResponse errorReply(RecordedRequest request, int status) {
            return "HEAD".equals(request.getMethod()) ? new MockResponse().setResponseCode(status) : reply(status, new JSONObject());
        }

        private static MockResponse reply(int status, JSONObject object) {
            return new MockResponse().setResponseCode(status).setHeader("Content-Type", "application/json").setBody(object.toString());
        }

        @Override public void close() throws IOException { socket.close(); }
    }
}
