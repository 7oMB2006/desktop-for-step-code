package community.stepcode.remote;

import android.annotation.SuppressLint;
import android.content.Context;
import android.net.Uri;
import android.view.View;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebMessage;
import android.webkit.WebMessagePort;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.util.Collections;
import java.util.HashMap;
import java.util.Map;
import java.util.function.Consumer;
import java.util.regex.Pattern;
import org.json.JSONException;
import org.json.JSONObject;

/** The WebView can display packaged assets and send typed messages, never browse or own a grant. */
final class RemoteWorkbenchView {
    private static final String HOST = "appassets.androidplatform.net";
    private static final String ORIGIN = "https://" + HOST;
    private static final String ENTRY = ORIGIN + "/index.html";
    private static final String PROTOCOL = "dfsc-android-workbench-v1";
    private static final int MAX_INPUT = 48_000;
    private static final Map<String, String> NO_CACHE = Collections.singletonMap("Cache-Control", "no-store");
    // Vite keeps dotted module names such as mermaid.core in generated chunks.
    private static final Pattern ASSET_PATH = Pattern.compile(
            "/assets/[A-Za-z0-9_-]+(?:\\.[A-Za-z0-9_-]+)*\\.(?:js|css|svg|png|webp|woff2?|ttf)");
    final FrameLayout root;
    private final WebView web;
    private final View cover;
    private WebMessagePort port;
    private JSONObject currentState;
    private boolean disposed;

    @SuppressLint("SetJavaScriptEnabled")
    RemoteWorkbenchView(Context context, Consumer<JSONObject> receive, Runnable rendererGone) {
        root = new FrameLayout(context);
        web = new WebView(context);
        cover = new View(context);
        root.setSaveFromParentEnabled(false);
        web.setSaveEnabled(false);
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setDomStorageEnabled(true);
        web.getSettings().setAllowFileAccess(false);
        web.getSettings().setAllowContentAccess(false);
        web.getSettings().setMixedContentMode(android.webkit.WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) { return true; }

            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                boolean get = "GET".equals(request.getMethod());
                // CSP limits these in-memory resources to images, and they are never top-level navigations.
                if (get && !request.isForMainFrame() && "data".equals(uri.getScheme()) && inlineImage(uri.toString())) return null;
                String asset = assetName(get, uri.getScheme(),
                        uri.getEncodedAuthority(), uri.getEncodedPath(), uri.getEncodedQuery());
                if (asset != null) {
                    try {
                        var headers = new HashMap<>(NO_CACHE);
                        headers.put("X-Content-Type-Options", "nosniff");
                        return new WebResourceResponse(mime(asset), null, 200, "OK", headers,
                                context.getAssets().open("workbench/" + asset));
                    } catch (IOException ignored) { /* Deny rather than falling through to the network. */ }
                }
                return new WebResourceResponse("text/plain", "UTF-8", 403, "Forbidden",
                        NO_CACHE, new ByteArrayInputStream(new byte[0]));
            }

            @Override public void onPageFinished(WebView view, String url) {
                if (disposed || !ENTRY.equals(url) || port != null) return;
                var channel = web.createWebMessageChannel();
                port = channel[0];
                port.setWebMessageCallback(new WebMessagePort.WebMessageCallback() {
                    @Override public void onMessage(WebMessagePort sender, WebMessage message) {
                        String data = message.getData();
                        if (disposed || sender != port || data == null || data.length() > MAX_INPUT || message.getPorts() != null
                                && message.getPorts().length > 0) return;
                        try { receive.accept(new JSONObject(data)); } catch (JSONException ignored) { /* Invalid local message. */ }
                    }
                });
                web.postWebMessage(new WebMessage(PROTOCOL, new WebMessagePort[]{channel[1]}), Uri.parse(ORIGIN));
                if (currentState != null) publish(currentState);
            }

            @Override public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                rendererGone.run();
                return true;
            }
        });
        root.addView(web, new FrameLayout.LayoutParams(-1, -1));
        root.addView(cover, new FrameLayout.LayoutParams(-1, -1));
        cover.setFocusable(false);
        updateTheme(context);
        conceal();
        web.loadUrl(ENTRY);
    }

    void updateTheme(Context context) {
        int color = context.getColor(R.color.canvas);
        web.setBackgroundColor(color);
        cover.setBackgroundColor(color);
        root.setBackgroundColor(color);
    }

    void publish(JSONObject state) {
        currentState = state;
        send("connection", message -> message.put("state", state));
    }

    void result(int id, Object value, String error) {
        send("result", message -> message.put("id", id).put(error == null ? "value" : "error",
                error != null ? error : value != null ? value : JSONObject.NULL));
    }

    void back() { send("back", message -> {}); }

    private interface Populate { void apply(JSONObject message) throws JSONException; }

    private void send(String type, Populate populate) {
        if (port == null || disposed) return;
        try {
            JSONObject message = new JSONObject().put("type", type);
            populate.apply(message);
            port.postMessage(new WebMessage(message.toString()));
        } catch (JSONException | IllegalStateException ignored) { /* The renderer may already be gone. */ }
    }

    void conceal() {
        web.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
        cover.setVisibility(View.VISIBLE);
        cover.setClickable(true);
    }

    void reveal(int presentation, Runnable draw) {
        if (!disposed) web.postVisualStateCallback(presentation, new WebView.VisualStateCallback() {
            @Override public void onComplete(long id) { if (!disposed) draw.run(); }
        });
    }

    void uncover() {
        cover.setVisibility(View.GONE);
        web.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_AUTO);
    }

    void dispose() {
        if (disposed) return;
        disposed = true;
        if (port != null) {
            try { port.close(); } catch (IllegalStateException ignored) { /* Renderer already gone. */ }
            port = null;
        }
        root.removeAllViews();
        web.destroy();
    }

    static String assetName(boolean get, String scheme, String authority, String path, String query) {
        if (!get || !"https".equals(scheme) || !HOST.equals(authority) || query != null || path == null) return null;
        if ("/index.html".equals(path) || "/StepCode.svg".equals(path)) return path.substring(1);
        if (!ASSET_PATH.matcher(path).matches()) return null;
        return path.substring(1);
    }

    static boolean inlineImage(String url) {
        if (url.length() > 6_000_000) return false;
        return url.startsWith("data:image/svg+xml;charset=utf-8,")
                || url.matches("(?s)^data:image/(?:png|jpeg|webp|gif|svg\\+xml);base64,.*");
    }

    private static String mime(String name) {
        if (name.endsWith(".html")) return "text/html";
        if (name.endsWith(".js")) return "application/javascript";
        if (name.endsWith(".css")) return "text/css";
        if (name.endsWith(".svg")) return "image/svg+xml";
        if (name.endsWith(".webp")) return "image/webp";
        if (name.endsWith(".png")) return "image/png";
        if (name.endsWith(".woff2")) return "font/woff2";
        if (name.endsWith(".woff")) return "font/woff";
        return "font/ttf";
    }
}
