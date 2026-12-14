package community.stepcode.remote;

import android.util.Base64;
import org.json.JSONException;
import org.json.JSONObject;

final class RemoteWorkbenchRequests {
    private record Target(String id, boolean create) {}

    static boolean supports(String action, boolean workbench) {
        return supports(action, workbench, false, false, false);
    }

    static boolean backgroundRequest(String action) {
        return action.equals("models") || action.equals("usage") || action.equals("schedules")
                || action.equals("scheduleWrite") || action.equals("image");
    }

    static boolean cancelPermission(String action, JSONObject input) {
        JSONObject answer = input == null ? null : input.optJSONObject("answer");
        return action.equals("permissionAnswer") && answer != null && answer.length() == 2
                && answer.has("id") && "cancel".equals(answer.optString("choice"));
    }

    static boolean supports(String action, boolean workbench, boolean projectTools, boolean modelPicker, boolean permissionPicker) {
        return switch (action) {
            case "catalog", "activity", "transcript" -> true;
            case "live", "tasks", "changes", "send", "receipt", "decision", "stop", "image", "saveOutput" -> workbench;
            case "usage", "schedules", "scheduleWrite" -> workbench && projectTools;
            case "models" -> workbench && modelPicker;
            case "permission", "permissionStatus", "permissionAnswer" -> workbench && permissionPicker;
            default -> false;
        };
    }

    static Object readOrWrite(RemoteClient client, String action, JSONObject input) throws Exception {
        if (!supports(action, client.workbench, client.projectTools, client.modelPicker, client.permissionPicker)) throw new RemoteClient.RemoteStatus(403);
        return switch (action) {
            case "catalog" -> {
                JSONObject value = client.catalog();
                RemotePages.catalog(value);
                yield value;
            }
            case "activity" -> client.activity();
            case "transcript" -> {
                JSONObject value = client.transcript(input.getString("sessionId"),
                        input.has("older") ? input.getString("older") : null);
                RemotePages.transcript(value);
                yield value;
            }
            case "live" -> {
                JSONObject value = client.live(input.getString("sessionId"));
                RemotePages.live(value);
                yield value;
            }
            case "image" -> {
                if (input.length() != 2) throw new JSONException("Invalid image target");
                var image = client.media(input.getString("sessionId"), input.getString("id"), true);
                yield new JSONObject().put("mime", image.type()).put("data", Base64.encodeToString(image.bytes(), Base64.NO_WRAP));
            }
            case "tasks", "changes" -> client.inspect(input.getString("sessionId"), action.equals("changes"));
            case "models" -> {
                var target = target(input);
                JSONObject value = client.models(target.id, target.create);
                RemotePages.models(value);
                yield value;
            }
            case "usage" -> client.usage(input.getString("projectId"));
            case "schedules" -> client.schedules(input.getString("projectId"));
            case "scheduleWrite" -> {
                client.writeSchedule(input.getString("projectId"), input.getJSONObject("change"));
                yield null;
            }
            case "send", "receipt" -> {
                var target = target(input.getJSONObject("target"));
                String id = input.getString("id");
                JSONObject value;
                if (action.equals("send"))
                    value = client.send(target.id, target.create, id, input.getString("message"), input.getJSONObject("options"));
                else value = client.receipt(target.id, target.create, id);
                RemotePages.receipt(value);
                yield value;
            }
            case "permission", "permissionStatus" -> {
                JSONObject value = client.permission(input.getString("sessionId"), input.getJSONObject("edit"), action.equals("permissionStatus"));
                RemotePages.permissionResult(value);
                yield value;
            }
            case "permissionAnswer" -> {
                var target = target(input.getJSONObject("target"));
                client.answerPermission(target.id, target.create, input.getJSONObject("answer"));
                yield null;
            }
            case "decision" -> {
                int option = input.getInt("option");
                if (option < 0 || option > 2) throw new JSONException("Invalid decision option");
                client.decide(input.getString("sessionId"), input.getString("id"), option, input.optJSONObject("form"));
                yield null;
            }
            case "stop" -> { client.stop(input.getString("sessionId"), input.getString("id")); yield null; }
            default -> throw new RemoteClient.RemoteStatus(403);
        };
    }

    private static Target target(JSONObject value) throws JSONException {
        if (value.length() != 1) throw new JSONException("Invalid target");
        return value.has("projectId") ? new Target(value.getString("projectId"), true)
                : new Target(value.getString("sessionId"), false);
    }
}
