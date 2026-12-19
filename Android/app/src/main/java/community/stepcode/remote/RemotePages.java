package community.stepcode.remote;

import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

final class RemotePages {
    private static final Set<String> LEVELS = Set.of("off", "minimal", "low", "medium", "high", "xhigh", "max", "ultra");
    private static final Set<String> MODEL_FIELDS = Set.of("provider", "id", "name", "providerName", "thinkingLevels",
            "thinkingServiceDefault", "input", "contextWindow", "maxTokens");
    private static final Set<String> ARTIFACT_KINDS = Set.of("website", "image", "document", "spreadsheet", "presentation", "audio", "video", "file");
    record Project(String id, String name, boolean canCreate) {}
    record Session(String id, String project, String name, String modified) {}
    record Catalog(List<Project> projects, List<Session> sessions, boolean truncated) {}
    record Part(String text, int tools, int failures, int running) {}
    record Reference(boolean user, String text, String annotation) {}
    record Message(int position, boolean user, List<Part> parts, List<Reference> quotes, boolean truncated) {}
    record Transcript(List<Message> messages, String older) {}
    record Field(String text, List<String> options, boolean custom) {}
    record Decision(String id, String kind, String title, String text, List<String> options, List<Field> form) {}
    record Live(boolean ready, boolean running, boolean plan, String permission, Transcript transcript,
                List<Decision> decisions, String stop, boolean localOnly) {}
    record Receipt(String status, Session session) {}

    static Catalog catalog(JSONObject object) throws JSONException {
        List<Project> projects = new ArrayList<>();
        List<Session> sessions = new ArrayList<>();
        var projectIds = new HashSet<String>();
        var sessionIds = new HashSet<String>();
        JSONArray roots = array(object, "projects", 500);
        for (int i = 0; i < roots.length(); i++) {
            JSONObject root = roots.getJSONObject(i);
            String id = text(root, "id", 36);
            if (!id.matches(RemoteClient.UUID) || !projectIds.add(id)) throw invalid();
            projects.add(new Project(id, text(root, "name", 200), root.optBoolean("canCreate")));
        }
        JSONArray rows = array(object, "sessions", 250);
        for (int i = 0; i < rows.length(); i++) {
            JSONObject row = rows.getJSONObject(i);
            Session session = session(row);
            if (!sessionIds.add(session.id()) || !projectIds.contains(session.project())) throw invalid();
            sessions.add(session);
        }
        return new Catalog(Collections.unmodifiableList(projects), Collections.unmodifiableList(sessions), object.getBoolean("truncated"));
    }

    static Transcript transcript(JSONObject object) throws JSONException {
        String older = object.has("older") ? text(object, "older", 52) : null;
        if (older != null && !older.matches(RemoteClient.OLDER)) throw invalid();
        var messages = new ArrayList<Message>();
        JSONArray rows = array(object, "messages", 16);
        int previous = -1;
        for (int i = 0; i < rows.length(); i++) {
            JSONObject row = rows.getJSONObject(i);
            int position = row.getInt("position");
            String role = text(row, "role", 9);
            if (position <= previous || !(role.equals("user") || role.equals("assistant"))) throw invalid();
            previous = position;
            var parts = new ArrayList<Part>();
            var quotes = new ArrayList<Reference>();
            if (row.has("parts") && role.equals("assistant")) {
                JSONArray blocks = array(row, "parts", 128);
                for (int j = 0; j < blocks.length(); j++) {
                    JSONObject block = blocks.getJSONObject(j);
                    switch (text(block, "type", 5)) {
                        case "text" -> parts.add(new Part(text(block, "text", 16_000), 0, 0, 0));
                        case "tools" -> {
                            JSONArray items = array(block, "items", 40);
                            int failures = 0, running = 0;
                            for (int k = 0; k < items.length(); k++) {
                                switch (items.getJSONObject(k).getString("state")) {
                                    case "failed" -> failures++;
                                    case "running" -> running++;
                                }
                            }
                            parts.add(new Part(null, items.length(), failures, running));
                        }
                        default -> throw invalid();
                    }
                }
            } else {
                parts.add(new Part(text(row, "text", 16_000), 0, 0, 0));
            }
            if (role.equals("user") && row.has("quotes")) {
                var references = array(row, "quotes", 8);
                for (int j = 0; j < references.length(); j++) {
                    var reference = references.getJSONObject(j);
                    var source = text(reference, "role", 9);
                    if (!(source.equals("user") || source.equals("assistant"))) throw invalid();
                    quotes.add(new Reference(source.equals("user"), text(reference, "text", 16_000),
                            reference.has("annotation") ? text(reference, "annotation", 16_000) : ""));
                }
            }
            if (row.has("images")) {
                var images = array(row, "images", 12);
                for (int j = 0; j < images.length(); j++) {
                    var image = images.getJSONObject(j);
                    mediaFile(image);
                    if (image.has("reference")) text(image, "reference", 4096);
                }
            }
            if (row.has("outputs")) {
                if (!role.equals("assistant")) throw invalid();
                var outputs = array(row, "outputs", 12);
                for (int j = 0; j < outputs.length(); j++) {
                    var output = outputs.getJSONObject(j);
                    String kind = text(output, "kind", 20);
                    if (!ARTIFACT_KINDS.contains(kind)) throw invalid();
                    text(output, "label", 160);
                    if (output.has("file") && !output.has("desktopOnly")) mediaFile(output.getJSONObject("file"));
                    else if (!(kind.equals("website") && !output.has("file") && output.getBoolean("desktopOnly"))) throw invalid();
                }
            }
            messages.add(new Message(position, role.equals("user"), List.copyOf(parts), List.copyOf(quotes), row.getBoolean("truncated")));
        }
        return new Transcript(Collections.unmodifiableList(messages), older);
    }

    private static void mediaFile(JSONObject file) throws JSONException {
        token(file, "id");
        text(file, "name", 320);
    }

    static Live live(JSONObject object) throws JSONException {
        JSONObject controls = object.optJSONObject("controls"), latest = object.optJSONObject("transcript");
        if (object.has("model")) modelChoice(object.getJSONObject("model"));
        String permission = object.optString("permission", "");
        if (!List.of("", "ask", "approve-for-me", "full-access").contains(permission)) throw invalid();
        List<Decision> decisions = new ArrayList<>();
        String stop = null;
        boolean local = false;
        if (controls != null) {
            stop = controls.has("stop") ? token(controls, "stop") : null;
            local = controls.getBoolean("localOnly");
            var items = array(controls, "decisions", 4);
            for (int i = 0; i < items.length(); i++) {
                var item = items.getJSONObject(i);
                String kind = text(item, "kind", 24);
                if (!List.of("permission", "question-permission", "question", "plan", "plan-feedback").contains(kind)) throw invalid();
                var fields = new ArrayList<Field>();
                if (item.has("form")) {
                    var form = array(item, "form", 12);
                    for (int j = 0; j < form.length(); j++) {
                        var field = form.getJSONObject(j);
                        fields.add(new Field(text(field, "text", 5000), strings(field, "options", 12, 500), field.getBoolean("custom")));
                    }
                }
                decisions.add(new Decision(token(item, "id"), kind, text(item, "title", 500), text(item, "text", 5000),
                        strings(item, "options", 3, 100), List.copyOf(fields)));
            }
        }
        return new Live(object.getBoolean("ready"), object.getBoolean("running"), object.getBoolean("plan"), permission,
                latest == null ? null : transcript(latest), List.copyOf(decisions), stop, local);
    }

    static Receipt receipt(JSONObject object) throws JSONException {
        String status = text(object, "status", 17);
        if (!List.of("pending", "accepted", "not-ready", "model-unavailable", "cancelled", "unknown").contains(status)) throw invalid();
        confirmation(object, status);
        return new Receipt(status, object.has("session") ? session(object.getJSONObject("session")) : null);
    }

    static void permissionResult(JSONObject object) throws JSONException {
        requireOnlyFields(object, Set.of("status", "confirmation"));
        String status = text(object, "status", 10);
        if (!List.of("pending", "applied", "cancelled", "not-ready").contains(status)) throw invalid();
        confirmation(object, status);
    }

    private static void confirmation(JSONObject object, String status) throws JSONException {
        if (!object.has("confirmation")) return;
        if (!status.equals("pending")) throw invalid();
        JSONObject confirmation = object.getJSONObject("confirmation");
        requireOnlyFields(confirmation, Set.of("token", "remainingMs"));
        token(confirmation, "token");
        long remaining = confirmation.getLong("remainingMs");
        if (remaining <= 0 || remaining > 120_000) throw invalid();
    }

    static void models(JSONObject object) throws JSONException {
        requireOnlyFields(object, Set.of("models", "current"));
        var rows = array(object, "models", 512);
        for (int i = 0; i < rows.length(); i++) {
            var model = rows.getJSONObject(i);
            requireOnlyFields(model, MODEL_FIELDS);
            modelIdentity(model);
            text(model, "name", 300);
            if (model.has("providerName")) text(model, "providerName", 200);
            if (!LEVELS.containsAll(strings(model, "thinkingLevels", LEVELS.size(), 7))) throw invalid();
            if (model.has("input") && !Set.of("text", "image", "audio", "video", "file")
                    .containsAll(strings(model, "input", 5, 5))) throw invalid();
            if (model.has("thinkingServiceDefault") && !Boolean.TRUE.equals(model.get("thinkingServiceDefault"))) throw invalid();
            for (String field : List.of("contextWindow", "maxTokens"))
                if (model.has(field) && (!(model.get(field) instanceof Number value)
                        || value.doubleValue() <= 0 || value.doubleValue() != value.longValue())) throw invalid();
        }
        if (object.has("current")) modelChoice(object.getJSONObject("current"));
    }

    static void modelChoice(JSONObject object) throws JSONException {
        requireOnlyFields(object, Set.of("provider", "id", "thinkingLevel"));
        modelIdentity(object);
        if (object.has("thinkingLevel") && !LEVELS.contains(text(object, "thinkingLevel", 7))) throw invalid();
    }

    private static void requireOnlyFields(JSONObject object, Set<String> fields) throws JSONException {
        var keys = object.keys();
        while (keys.hasNext()) if (!fields.contains(keys.next())) throw invalid();
    }

    private static void modelIdentity(JSONObject object) throws JSONException {
        if (text(object, "provider", 200).trim().isEmpty() || text(object, "id", 300).trim().isEmpty()) throw invalid();
    }

    private static Session session(JSONObject row) throws JSONException {
        String id = token(row, "id"), project = text(row, "projectId", 36);
        if (!project.matches(RemoteClient.UUID)) throw invalid();
        return new Session(id, project, text(row, "name", 200), row.has("modified") ? text(row, "modified", 32) : null);
    }

    private static String token(JSONObject object, String field) throws JSONException {
        String value = text(object, field, 43);
        if (!value.matches(RemoteClient.TOKEN)) throw invalid();
        return value;
    }

    private static List<String> strings(JSONObject object, String field, int max, int length) throws JSONException {
        var list = array(object, field, max);
        var result = new ArrayList<String>();
        for (int i = 0; i < list.length(); i++) {
            if (!(list.get(i) instanceof String string) || string.length() > length) throw invalid();
            result.add(string);
        }
        return List.copyOf(result);
    }

    private static JSONArray array(JSONObject object, String field, int max) throws JSONException {
        JSONArray result = object.getJSONArray(field);
        if (result.length() > max) throw invalid();
        return result;
    }

    private static String text(JSONObject object, String field, int max) throws JSONException {
        Object value = object.get(field);
        if (!(value instanceof String string) || string.length() > max) throw invalid();
        return string;
    }

    private static JSONException invalid() { return new JSONException("Invalid DFSC remote page"); }
}
