package community.stepcode.remote;

import android.content.res.ColorStateList;
import android.graphics.drawable.GradientDrawable;
import android.text.Editable;
import android.text.InputType;
import android.text.TextUtils;
import android.text.TextWatcher;
import android.view.Gravity;
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.ImageButton;
import android.widget.LinearLayout;
import android.widget.PopupMenu;
import android.widget.PopupWindow;
import android.widget.ScrollView;
import android.widget.TextView;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Objects;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

final class RemoteComposer {
    record Quote(boolean user, String text) {}

    static final class Draft {
        String text = "", mode, permission = "ask", receipt;
        Boolean expectedPlan;
        boolean ultra, review;
        int notice;
        final ArrayList<Quote> quotes = new ArrayList<>();

        boolean add(Quote quote) {
            if (quotes.contains(quote)) return true;
            int bytes = bytes(quote.text()) + quotes.stream().mapToInt(item -> bytes(item.text()) + 1).sum();
            return !quote.text().isBlank() && bytes <= 8192 && quotes.size() < 8 && quotes.add(quote);
        }

        void syncPlan(boolean active) {
            if (expectedPlan != null && expectedPlan == active) return;
            if (expectedPlan != null) notice = R.string.launch_changed;
            expectedPlan = active;
            mode = active ? "plan" : null;
            ultra = review = false;
        }

        JSONObject options() throws JSONException {
            var value = new JSONObject().put("permission", permission).put("expectedPlan", Boolean.TRUE.equals(expectedPlan));
            if (mode != null) value.put("mode", mode);
            if (ultra) value.put("ultracode", true);
            if (review) value.put("review", true);
            if (!quotes.isEmpty()) {
                var refs = new JSONArray();
                for (Quote quote : quotes) refs.put(new JSONObject().put("role", quote.user() ? "user" : "assistant").put("text", quote.text()));
                value.put("quotes", refs);
            }
            return value;
        }

        void accepted() {
            text = "";
            receipt = mode = null;
            expectedPlan = null;
            ultra = review = false;
            quotes.clear();
            notice = R.string.send_accepted;
        }

        static int bytes(String text) { return text.getBytes(StandardCharsets.UTF_8).length; }
    }

    final LinearLayout root;
    private final RemoteScreen screen;
    private final EditText input;
    private final LinearLayout field, refs, feedback, tools;
    private final Button launch, permission, quote, lookup;
    private final TextView notice;
    private final ImageButton send;
    private Draft draft;
    private boolean ready, enabled, create, auto, running, binding;
    private Runnable onSend, stop, check;
    private PopupMenu menu;
    private PopupWindow preview;

    RemoteComposer(RemoteScreen screen) {
        this.screen = screen;
        root = screen.column();
        root.setPadding(screen.dp(12), screen.dp(4), screen.dp(12), screen.dp(6));
        root.setVisibility(View.GONE);
        refs = screen.row();
        quote = button(R.string.view_quotes, R.drawable.ic_quote, true);
        quote.setOnClickListener(view -> preview());
        refs.addView(quote, new LinearLayout.LayoutParams(-1, -2));
        root.addView(refs);
        field = screen.column();
        field.setPadding(screen.dp(7), 0, screen.dp(7), screen.dp(3));
        root.addView(field);
        input = new EditText(screen.context);
        input.setId(View.generateViewId());
        input.setSaveEnabled(false);
        input.setFreezesText(false);
        input.setTextSize(15);
        input.setTextColor(screen.color(R.color.ink));
        input.setHintTextColor(screen.color(R.color.quiet));
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
        input.setMaxLines(4);
        input.setMinHeight(screen.dp(47));
        input.setPadding(screen.dp(7), screen.dp(6), screen.dp(7), screen.dp(4));
        input.setBackground(null);
        input.setOnFocusChangeListener((view, focus) -> frame(focus));
        frame(false);
        field.addView(input, new LinearLayout.LayoutParams(-1, -2));
        input.addTextChangedListener(new TextWatcher() {
            @Override public void beforeTextChanged(CharSequence s, int start, int count, int after) {}
            @Override public void onTextChanged(CharSequence s, int start, int before, int count) {
                if (binding || draft == null) return;
                draft.text = s.toString();
                if (draft.receipt == null) draft.notice = 0;
                update();
            }
            @Override public void afterTextChanged(Editable editable) {}
        });
        tools = screen.row();
        tools.setGravity(Gravity.END | Gravity.CENTER_VERTICAL);
        permission = button(R.string.ask, R.drawable.ic_shield, true);
        launch = button(R.string.launch, R.drawable.ic_launch, true);
        tools.addView(permission, new LinearLayout.LayoutParams(0, -2, 1));
        tools.addView(launch, new LinearLayout.LayoutParams(0, -2, 1));
        send = screen.iconButton(R.drawable.ic_send, R.string.send, () -> {
            if (stop != null) stop.run();
            else if (onSend != null) onSend.run();
        });
        tools.addView(send);
        permission.setOnClickListener(view -> permissionMenu());
        launch.setOnClickListener(view -> launchMenu());
        field.addView(tools);
        feedback = screen.row();
        feedback.setPadding(screen.dp(4), 0, 0, 0);
        notice = screen.text("", 12, R.color.quiet);
        notice.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        feedback.addView(notice, new LinearLayout.LayoutParams(0, -2, 1));
        lookup = button(R.string.check_receipt, R.drawable.ic_refresh, false);
        lookup.setOnClickListener(view -> { if (check != null) check.run(); });
        feedback.addView(lookup, new LinearLayout.LayoutParams(-2, -2));
        root.addView(feedback);
    }

    void bind(Draft next, boolean newChat, boolean canAutoApprove, boolean ready, boolean enabled, boolean running,
              Runnable send, Runnable stop, Runnable check) {
        if (next != draft) {
            dismiss();
            input.clearFocus();
        }
        draft = next;
        create = newChat;
        auto = canAutoApprove;
        this.ready = ready;
        this.enabled = enabled;
        this.running = running;
        this.onSend = send;
        this.stop = stop;
        this.check = check;
        if (next == null) dismiss();
        String value = next == null ? "" : next.text;
        if (!value.contentEquals(input.getText())) {
            binding = true;
            input.setText(value);
            input.setSelection(value.length());
            binding = false;
        }
        root.setVisibility(next == null && stop == null ? View.GONE : View.VISIBLE);
        update();
    }

    void dismiss() {
        if (menu != null) menu.dismiss();
        if (preview != null) preview.dismiss();
    }

    private void frame(boolean focus) {
        GradientDrawable frame = screen.shape(R.color.surface, 8, 0);
        frame.setStroke(screen.dp(focus ? 2 : 1), screen.color(focus ? R.color.accent : R.color.divider));
        field.setBackground(frame);
    }

    private void update() {
        boolean composing = draft != null;
        input.setVisibility(composing ? View.VISIBLE : View.GONE);
        launch.setVisibility(composing ? View.VISIBLE : View.GONE);
        permission.setVisibility(composing ? View.VISIBLE : View.GONE);
        int action = stop != null ? R.string.stop : R.string.send;
        send.setImageResource(stop != null ? R.drawable.ic_stop : R.drawable.ic_send);
        send.setContentDescription(screen.context.getText(action));
        send.setTooltipText(screen.context.getText(action));
        boolean actionable = enabled && (stop != null || composing && ready && draft.receipt == null && !draft.text.isBlank());
        send.setEnabled(actionable);
        send.setAlpha(actionable ? 1f : 0.45f);
        send.setBackground(screen.target(R.color.accent, R.color.on_accent, 8));
        send.setImageTintList(ColorStateList.valueOf(screen.color(R.color.on_accent)));
        if (!composing) {
            refs.setVisibility(View.GONE);
            feedback.setVisibility(View.GONE);
            return;
        }
        boolean unlocked = draft.receipt == null;
        boolean editable = enabled && unlocked;
        input.setEnabled(editable);
        input.setHint(create ? R.string.first_prompt : R.string.message_hint);
        refs.setVisibility(draft.quotes.isEmpty() ? View.GONE : View.VISIBLE);
        if (!draft.quotes.isEmpty()) {
            var count = screen.context.getResources().getQuantityString(R.plurals.quote_count, draft.quotes.size(), draft.quotes.size());
            var excerpt = draft.quotes.get(0).text().trim().split("\\R", 2)[0];
            quote.setText(count + " \u00b7 " + excerpt);
            quote.setContentDescription(count + ", " + screen.context.getText(R.string.view_quotes));
        }
        quote.setEnabled(editable);
        permission.setText(!create && draft.expectedPlan == null ? R.string.permission : permissionLabel(draft.permission));
        boolean hasModes = draft.mode != null || draft.ultra || draft.review;
        String mode = draft.mode == null ? "" : screen.context.getString(draft.mode.equals("plan") ? R.string.plan_mode : R.string.goal_mode);
        launch.setText(draft.review ? screen.context.getString(R.string.review_mode)
                : !hasModes ? screen.context.getString(R.string.launch)
                : mode + (draft.ultra ? (mode.isEmpty() ? "" : " + ") + screen.context.getString(R.string.ultracode) : ""));
        launch.setTextColor(screen.color(hasModes ? R.color.accent : R.color.ink));
        launch.setEnabled(editable && (create || draft.expectedPlan != null));
        permission.setEnabled(editable && (create || draft.expectedPlan != null));
        int label = draft.notice != 0 ? draft.notice : running ? R.string.running
                : !ready ? R.string.send_blocked : 0;
        feedback.setVisibility(label == 0 && unlocked ? View.GONE : View.VISIBLE);
        notice.setText(label == 0 ? "" : screen.context.getText(label));
        lookup.setVisibility(unlocked ? View.GONE : View.VISIBLE);
        lookup.setEnabled(enabled);
    }

    private int permissionLabel(String value) {
        return switch (value) {
            case "approve-for-me" -> R.string.approve_for_me;
            case "full-access" -> R.string.full_access;
            case "ask" -> R.string.ask;
            default -> R.string.permission;
        };
    }

    private void permissionMenu() {
        if (draft == null || draft.receipt != null || !enabled) return;
        final Draft owner = draft;
        menu = new PopupMenu(screen.context, permission, Gravity.START);
        var choices = menu.getMenu();
        choices.add(1, 1, 0, R.string.ask).setCheckable(true).setChecked(draft.permission.equals("ask"))
                .setEnabled(create);
        choices.add(1, 2, 1, R.string.approve_for_me).setCheckable(true).setChecked(draft.permission.equals("approve-for-me"))
                .setEnabled(create && auto);
        choices.add(1, 3, 2, R.string.full_access_local).setCheckable(true).setChecked(draft.permission.equals("full-access"))
                .setEnabled(false);
        choices.setGroupCheckable(1, true, true);
        if (!create) choices.add(0, 4, 3, R.string.existing_permission).setEnabled(false);
        else if (!auto) choices.add(0, 4, 3, R.string.auto_permission_local).setEnabled(false);
        menu.setOnMenuItemClickListener(item -> {
            if (draft != owner || !create || owner.receipt != null || !enabled) return false;
            if (item.getItemId() == 1) owner.permission = "ask";
            else if (item.getItemId() == 2 && auto) owner.permission = "approve-for-me";
            else return false;
            update();
            return true;
        });
        menu.show();
    }

    private void launchMenu() {
        if (draft == null || draft.receipt != null || !enabled) return;
        Draft owner = draft;
        Boolean plan = draft.expectedPlan;
        menu = new PopupMenu(screen.context, launch, Gravity.START);
        var choices = menu.getMenu();
        choices.add(1, 1, 0, R.string.normal_mode).setCheckable(true).setChecked(draft.mode == null);
        choices.add(1, 2, 1, R.string.plan_mode).setCheckable(true).setChecked("plan".equals(draft.mode));
        choices.add(1, 3, 2, R.string.goal_mode).setCheckable(true).setChecked("goal".equals(draft.mode));
        choices.setGroupCheckable(1, true, true);
        choices.add(2, 4, 3, R.string.ultracode).setCheckable(true).setChecked(draft.ultra);
        choices.add(2, 5, 4, R.string.review_mode).setCheckable(true).setChecked(draft.review);
        menu.setOnMenuItemClickListener(item -> {
            if (draft != owner || owner.receipt != null || !enabled || !Objects.equals(owner.expectedPlan, plan)) return false;
            if (item.getItemId() <= 3) {
                owner.mode = switch (item.getItemId()) { case 2 -> "plan"; case 3 -> "goal"; default -> null; };
                if (owner.mode != null) owner.review = false;
            } else if (item.getItemId() == 4) {
                owner.ultra = !owner.ultra;
                owner.review = false;
            } else {
                owner.review = !owner.review;
                if (owner.review) { owner.mode = null; owner.ultra = false; }
            }
            update();
            return true;
        });
        menu.show();
    }

    private void preview() {
        if (draft == null || draft.receipt != null || !enabled || draft.quotes.isEmpty()) return;
        Draft owner = draft;
        var scroll = new ScrollView(screen.context);
        var list = screen.column();
        list.setPadding(screen.dp(4), screen.dp(4), screen.dp(4), screen.dp(4));
        scroll.addView(list);
        for (Quote item : owner.quotes) {
            var row = screen.row();
            var excerpt = screen.text(item.text(), 14, R.color.ink);
            excerpt.setPadding(screen.dp(8), screen.dp(8), screen.dp(4), screen.dp(8));
            row.addView(excerpt, new LinearLayout.LayoutParams(0, -2, 1));
            row.addView(screen.iconButton(R.drawable.ic_close, R.string.remove_quote, () -> {
                if (draft != owner || owner.receipt != null || !enabled) return;
                owner.quotes.remove(item);
                preview.dismiss();
                update();
                quote.post(() -> { if (draft == owner) preview(); });
            }));
            list.addView(row);
            screen.divider(list);
        }
        int display = screen.context.getResources().getDisplayMetrics().widthPixels;
        int width = Math.min(screen.dp(420), display - screen.dp(24));
        list.measure(View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY), View.MeasureSpec.UNSPECIFIED);
        preview = new PopupWindow(scroll, width, Math.min(screen.dp(224), list.getMeasuredHeight()), true);
        preview.setBackgroundDrawable(screen.shape(R.color.surface, 8, R.color.divider));
        preview.setElevation(screen.dp(4));
        preview.setOutsideTouchable(true);
        preview.showAsDropDown(quote, 0, 0, Gravity.START);
    }

    View quoteButton(String label, Runnable open) {
        var button = button(R.string.view_quotes, R.drawable.ic_quote, true);
        button.setText(label);
        button.setTextColor(screen.color(R.color.quiet));
        button.setOnClickListener(view -> open.run());
        return button;
    }

    private Button button(int label, int icon, boolean disclosure) {
        Button button = new Button(screen.context);
        button.setAllCaps(false);
        button.setMinWidth(0);
        button.setMinimumWidth(0);
        button.setMinHeight(screen.dp(44));
        button.setMinimumHeight(screen.dp(44));
        button.setPadding(screen.dp(6), 0, screen.dp(6), 0);
        button.setTextSize(13);
        button.setTextColor(screen.color(R.color.ink));
        button.setText(label);
        button.setGravity(Gravity.START | Gravity.CENTER_VERTICAL);
        button.setSingleLine(true);
        button.setEllipsize(TextUtils.TruncateAt.END);
        button.setLetterSpacing(0);
        var leading = screen.context.getDrawable(icon).mutate();
        leading.setTint(screen.color(R.color.quiet));
        var trailing = disclosure ? screen.context.getDrawable(R.drawable.ic_disclosure).mutate() : null;
        if (trailing != null) trailing.setTint(screen.color(R.color.quiet));
        button.setCompoundDrawablesRelativeWithIntrinsicBounds(leading, null, trailing, null);
        button.setCompoundDrawablePadding(screen.dp(4));
        button.setBackground(screen.target(R.color.surface, R.color.accent, 8));
        return button;
    }
}
