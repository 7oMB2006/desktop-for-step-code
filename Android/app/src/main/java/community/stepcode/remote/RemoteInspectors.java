package community.stepcode.remote;

import android.app.AlertDialog;
import android.graphics.Typeface;
import android.text.InputFilter;
import android.text.InputType;
import android.view.View;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.RadioButton;
import android.widget.RadioGroup;
import android.widget.ScrollView;
import android.widget.Toast;
import java.util.ArrayList;
import java.util.List;
import java.util.function.BiConsumer;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

final class RemoteInspectors {
    private record Answer(RemotePages.Field field, RadioGroup choices, int customId, EditText custom) {}

    static AlertDialog decision(RemoteScreen screen, int label, RemotePages.Decision decision,
                                BiConsumer<Integer, JSONObject> dispatch) {
        var container = content(screen);
        var root = (LinearLayout) container.getChildAt(0);
        if (!decision.text().isEmpty()) append(screen, root, decision.text(), R.color.ink);
        var fields = new ArrayList<Answer>();
        for (var field : decision.form()) {
            append(screen, root, field.text(), R.color.ink);
            var choices = new RadioGroup(screen.context);
            int customId = View.generateViewId();
            for (int i = 0; i < field.options().size(); i++) {
                var option = new RadioButton(screen.context);
                option.setId(View.generateViewId());
                option.setText(field.options().get(i));
                choices.addView(option);
            }
            if (field.custom() && !field.options().isEmpty()) {
                var option = new RadioButton(screen.context);
                option.setId(customId);
                option.setText(R.string.custom_answer);
                choices.addView(option);
            }
            root.addView(choices);
            var custom = new EditText(screen.context);
            custom.setSaveEnabled(false);
            custom.setHint(R.string.custom_answer);
            custom.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE);
            custom.setMaxLines(4);
            custom.setFilters(new InputFilter[]{new InputFilter.LengthFilter(1000)});
            custom.setVisibility(field.custom() && field.options().isEmpty() ? View.VISIBLE : View.GONE);
            root.addView(custom);
            choices.setOnCheckedChangeListener((group, id) -> custom.setVisibility(id == customId ? View.VISIBLE : View.GONE));
            fields.add(new Answer(field, choices, customId, custom));
        }
        var builder = new AlertDialog.Builder(screen.context).setTitle(label).setView(container)
                .setPositiveButton(button(screen, decision, 0), null);
        if (decision.options().size() > 1) builder.setNegativeButton(button(screen, decision, 1), (dialog, which) -> dispatch.accept(1, null));
        if (decision.options().size() > 2) builder.setNeutralButton(button(screen, decision, 2), (dialog, which) -> dispatch.accept(2, null));
        AlertDialog dialog = builder.show();
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(view -> {
            try {
                JSONObject form = fields.isEmpty() ? null : new JSONObject();
                for (int i = 0; i < fields.size(); i++) {
                    var row = fields.get(i);
                    int id = row.choices().getCheckedRadioButtonId();
                    if (row.field().options().isEmpty() || id == row.customId()) {
                        String value = row.custom().getText().toString().trim();
                        if (value.isEmpty()) { row.custom().requestFocus(); throw new JSONException("Missing answer"); }
                        if (id == row.customId()) form.put("q" + i, "custom");
                        form.put("c" + i, value);
                    } else {
                        int index = row.choices().indexOfChild(row.choices().findViewById(id));
                        if (index < 0 || index >= row.field().options().size()) throw new JSONException("Missing answer");
                        form.put("q" + i, Integer.toString(index));
                    }
                }
                dispatch.accept(0, form);
            } catch (JSONException error) {
                Toast.makeText(screen.context, R.string.answer_required, Toast.LENGTH_SHORT).show();
            }
        });
        return dialog;
    }

    private static CharSequence button(RemoteScreen screen, RemotePages.Decision request, int index) {
        if (!request.form().isEmpty()) return screen.context.getText(index == 0 ? R.string.submit_answer : R.string.cancel);
        if (index >= request.options().size()) return screen.context.getText(R.string.close);
        String[] labels = request.options().get(index).split(" / ", 2);
        if (!screen.context.getResources().getConfiguration().getLocales().get(0).getLanguage().equals("zh")) return labels[0];
        return labels[labels.length - 1];
    }

    static AlertDialog references(RemoteScreen screen, List<RemotePages.Reference> quotes) {
        var container = content(screen);
        var list = (LinearLayout) container.getChildAt(0);
        for (var quote : quotes) {
            if (list.getChildCount() > 0) screen.divider(list);
            append(screen, list, screen.context.getText(quote.user() ? R.string.quote_user : R.string.quote_assistant), R.color.quiet);
            append(screen, list, quote.text(), R.color.ink);
            if (!quote.annotation().isEmpty()) append(screen, list, quote.annotation(), R.color.quiet);
        }
        return new AlertDialog.Builder(screen.context).setTitle(R.string.view_quotes)
                .setView(container).setPositiveButton(R.string.close, null).show();
    }

    static AlertDialog inspector(RemoteScreen screen, boolean changes, JSONObject data) {
        var container = content(screen);
        var list = (LinearLayout) container.getChildAt(0);
        if (data == null) append(screen, list, screen.context.getText(R.string.inspector_unavailable), R.color.quiet);
        else if (changes) changes(screen, list, data);
        else tasks(screen, list, data);
        return new AlertDialog.Builder(screen.context).setTitle(changes ? R.string.changes : R.string.tasks)
                .setView(container).setPositiveButton(R.string.close, null).show();
    }

    private static void tasks(RemoteScreen screen, LinearLayout root, JSONObject data) {
        if (data.has("plan")) append(screen, root, data.optString("plan"), R.color.ink);
        taskList(screen, root, data.optJSONArray("tasks"));
        var history = data.optJSONArray("history");
        if (history != null) for (int i = 0; i < history.length(); i++) {
            var entry = history.optJSONObject(i);
            if (entry == null) continue;
            disclose(screen, root, entry.optString("title"), details -> taskList(screen, details, entry.optJSONArray("tasks")));
        }
        if (data.optBoolean("truncated")) append(screen, root, screen.context.getText(R.string.inspector_partial), R.color.warning);
    }

    private static void taskList(RemoteScreen screen, LinearLayout root, JSONArray rows) {
        if (rows == null || rows.length() == 0) {
            append(screen, root, screen.context.getText(R.string.no_tasks), R.color.quiet);
            return;
        }
        for (int i = 0; i < rows.length(); i++) {
            var task = rows.optJSONObject(i);
            if (task == null) continue;
            String name = task.optString("subject"), description = task.optString("description");
            int status = switch (task.optString("status")) {
                case "completed" -> R.string.task_done;
                case "in_progress" -> R.string.running;
                case "failed" -> R.string.task_failed;
                default -> R.string.task_pending;
            };
            String title = name + " · " + screen.context.getString(status);
            if (description.isEmpty()) append(screen, root, title, R.color.ink);
            else disclose(screen, root, title, details -> append(screen, details, description, R.color.ink));
        }
    }

    private static void changes(RemoteScreen screen, LinearLayout root, JSONObject data) {
        var files = data.optJSONArray("files");
        if (files == null || files.length() == 0) append(screen, root, screen.context.getText(R.string.no_changes), R.color.quiet);
        if (files != null) for (int i = 0; i < files.length(); i++) {
            var file = files.optJSONObject(i);
            if (file == null) continue;
            disclose(screen, root, file.optString("path") + "  +" + file.optInt("added") + " −" + file.optInt("removed"), details -> {
                var edits = file.optJSONArray("edits");
                if (edits == null) return;
                for (int j = 0; j < edits.length(); j++) {
                    var edit = edits.optJSONObject(j);
                    var rows = edit != null ? edit.optJSONArray("rows") : null;
                    if (rows == null) continue;
                    var diff = new android.text.SpannableStringBuilder();
                    for (int k = 0; k < rows.length(); k++) {
                        var row = rows.optJSONObject(k);
                        if (row == null) continue;
                        int start = diff.length();
                        String kind = row.optString("kind");
                        diff.append(kind.equals("add") ? "+" : kind.equals("remove") ? "-" : " ").append(row.optString("text")).append('\n');
                        int tone = kind.equals("add") ? R.color.success : kind.equals("remove") ? R.color.danger : R.color.quiet;
                        diff.setSpan(new android.text.style.ForegroundColorSpan(screen.color(tone)), start, diff.length(), 0);
                    }
                    var text = screen.text(diff, 13, R.color.ink);
                    text.setTypeface(Typeface.MONOSPACE);
                    text.setTextIsSelectable(true);
                    details.addView(text);
                }
            });
        }
        if (data.optBoolean("incomplete")) append(screen, root, screen.context.getText(R.string.inspector_partial), R.color.warning);
    }

    private static void disclose(RemoteScreen screen, LinearLayout root, String title, java.util.function.Consumer<LinearLayout> fill) {
        var row = screen.text(title, 14, R.color.ink);
        row.setMinHeight(screen.dp(44));
        row.setGravity(android.view.Gravity.CENTER_VERTICAL);
        row.setFocusable(true);
        row.setPadding(screen.dp(6), screen.dp(4), screen.dp(6), screen.dp(4));
        row.setBackground(screen.target(R.color.surface, R.color.accent, 8));
        var arrow = screen.context.getDrawable(R.drawable.ic_disclosure).mutate();
        arrow.setTint(screen.color(R.color.quiet));
        row.setCompoundDrawablesRelativeWithIntrinsicBounds(null, null, arrow, null);
        row.setCompoundDrawablePadding(screen.dp(8));
        root.addView(row);
        var content = screen.column();
        content.setVisibility(View.GONE);
        content.setPadding(screen.dp(6), 0, screen.dp(6), screen.dp(8));
        root.addView(content);
        row.setOnClickListener(view -> {
            boolean open = content.getVisibility() != View.VISIBLE;
            if (open && content.getChildCount() == 0) fill.accept(content);
            content.setVisibility(open ? View.VISIBLE : View.GONE);
            row.setSelected(open);
        });
        screen.divider(root);
    }

    private static ScrollView content(RemoteScreen screen) {
        var scroll = new ScrollView(screen.context);
        var root = screen.column();
        root.setPadding(screen.dp(20), screen.dp(8), screen.dp(20), screen.dp(8));
        scroll.addView(root);
        return scroll;
    }

    private static void append(RemoteScreen screen, LinearLayout root, CharSequence text, int color) {
        var line = screen.text(text, 14, color);
        line.setPadding(0, screen.dp(4), 0, screen.dp(6));
        line.setTextIsSelectable(true);
        root.addView(line);
    }
}
