package community.stepcode.remote;

import android.content.Context;
import android.content.res.ColorStateList;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.graphics.drawable.StateListDrawable;
import android.text.TextUtils;
import android.text.format.DateUtils;
import android.view.ActionMode;
import android.view.Gravity;
import android.view.Menu;
import android.view.MenuItem;
import android.view.View;
import android.widget.Button;
import android.widget.ImageButton;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import java.time.Instant;
import java.time.format.DateTimeParseException;
import java.util.function.Consumer;

final class RemoteScreen {
    final LinearLayout root;
    final Context context;
    final RemoteComposer composer;
    private final LinearLayout bar;
    private final ScrollView scroll;
    private final LinearLayout body;
    private final TextView footer;
    private int revision;
    private ActionMode selection;

    RemoteScreen(Context context) {
        this.context = context;
        root = column();
        root.setBackgroundColor(color(R.color.surface));
        bar = row();
        bar.setMinimumHeight(dp(56));
        bar.setPadding(dp(8), 0, dp(8), 0);
        root.addView(bar, new LinearLayout.LayoutParams(-1, -2));
        divider(root);
        scroll = new ScrollView(context);
        scroll.setFillViewport(true);
        scroll.setBackgroundColor(color(R.color.canvas));
        root.addView(scroll, new LinearLayout.LayoutParams(-1, 0, 1));
        body = column();
        scroll.addView(body, new ScrollView.LayoutParams(-1, -2));
        divider(root);
        composer = new RemoteComposer(this);
        root.addView(composer.root, new LinearLayout.LayoutParams(-1, -2));
        footer = text("", 13, R.color.quiet);
        footer.setPadding(dp(16), dp(10), dp(16), dp(10));
        root.addView(footer, new LinearLayout.LayoutParams(-1, -2));
    }

    void reset(CharSequence title, Runnable back, Runnable refresh, Runnable disconnect, String host, boolean connected,
               boolean writable, boolean controllable, Runnable inspect) {
        revision++;
        bar.removeAllViews();
        clearBody();
        int gutter = dp(16 + Math.max(0, (context.getResources().getConfiguration().screenWidthDp - 660) / 2));
        body.setPadding(gutter, dp(16), gutter, dp(24));
        if (back != null) {
            bar.addView(iconButton(R.drawable.ic_back, R.string.back, back));
        } else {
            ImageView brand = new ImageView(context);
            brand.setImageResource(R.drawable.step_code);
            brand.setPadding(dp(8), dp(6), dp(8), dp(6));
            bar.addView(brand, new LinearLayout.LayoutParams(dp(42), dp(36)));
        }
        TextView heading = text(title, 17, R.color.ink);
        heading.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        heading.setMaxLines(2);
        heading.setEllipsize(TextUtils.TruncateAt.END);
        heading.setAccessibilityHeading(true);
        bar.addView(heading, new LinearLayout.LayoutParams(0, -2, 1));
        if (inspect != null) bar.addView(iconButton(R.drawable.ic_tasks, R.string.inspect, inspect));
        if (refresh != null) bar.addView(iconButton(R.drawable.ic_refresh, R.string.refresh, refresh));
        if (disconnect != null) bar.addView(iconButton(R.drawable.ic_unlink, R.string.disconnect, disconnect));
        footer.setText(connected ? context.getString(writable || controllable ? R.string.connected : R.string.read_only) + "   ·   " + host
                : context.getString(R.string.lan));
        footer.setVisibility(inspect != null && (writable || controllable) ? View.GONE : View.VISIBLE);
        footer.setTextColor(color(connected ? R.color.success : R.color.quiet));
    }

    void heading(int label) {
        TextView view = text(context.getText(label), 22, R.color.ink);
        view.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        view.setAccessibilityHeading(true);
        block(view, 0, 8);
    }

    void note(CharSequence value, int tone) {
        TextView view = text(value, 14, tone);
        view.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        block(view, 0, 12);
    }

    void action(int label, int icon, boolean primary, Runnable invoke) {
        Button button = new Button(context);
        button.setAllCaps(false);
        button.setLetterSpacing(0);
        button.setTextSize(15);
        button.setText(label);
        int fg = primary ? R.color.on_accent : R.color.accent;
        button.setTextColor(color(fg));
        button.setPadding(dp(14), dp(8), dp(14), dp(8));
        button.setMinHeight(dp(48));
        button.setMinimumHeight(dp(48));
        button.setBackground(target(primary ? R.color.accent : R.color.surface, primary ? fg : R.color.accent, 8));
        if (icon != 0) {
            var image = context.getDrawable(icon).mutate();
            image.setTint(color(fg));
            button.setCompoundDrawablesRelativeWithIntrinsicBounds(image, null, null, null);
            button.setCompoundDrawablePadding(dp(8));
        }
        button.setOnClickListener(view -> invoke.run());
        var measure = new LinearLayout.LayoutParams(-2, -2);
        measure.bottomMargin = dp(8);
        body.addView(button, measure);
    }

    void item(int symbol, String title, String subtitle, Runnable open) {
        LinearLayout line = row();
        line.setMinimumHeight(dp(56));
        line.setPadding(dp(10), dp(8), dp(10), dp(8));
        line.setBackground(target(R.color.canvas, R.color.accent, 8));
        line.setFocusable(true);
        line.setOnClickListener(view -> open.run());
        line.setContentDescription(subtitle.isEmpty() ? title : title + ", " + subtitle);
        line.addView(icon(symbol, R.color.quiet), new LinearLayout.LayoutParams(dp(24), dp(24)));
        LinearLayout copy = column();
        copy.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
        TextView name = text(title, 15, R.color.ink);
        name.setMaxLines(2);
        name.setEllipsize(TextUtils.TruncateAt.END);
        copy.addView(name);
        if (!subtitle.isEmpty()) copy.addView(text(subtitle, 13, R.color.quiet));
        var measure = new LinearLayout.LayoutParams(0, -2, 1);
        measure.setMarginStart(dp(10));
        measure.setMarginEnd(dp(8));
        line.addView(copy, measure);
        line.addView(icon(R.drawable.ic_next, R.color.quiet), new LinearLayout.LayoutParams(dp(16), dp(16)));
        body.addView(line, new LinearLayout.LayoutParams(-1, -2));
        divider(body);
    }

    String modified(String date) {
        if (date == null) return "";
        try {
            return DateUtils.formatDateTime(context, Instant.parse(date).toEpochMilli(),
                    DateUtils.FORMAT_SHOW_DATE | DateUtils.FORMAT_ABBREV_MONTH | DateUtils.FORMAT_SHOW_TIME);
        } catch (DateTimeParseException error) { return ""; }
    }

    void message(RemotePages.Message message, Consumer<RemoteComposer.Quote> quote, Runnable openQuotes) {
        LinearLayout prose = column();
        var outer = new LinearLayout.LayoutParams(message.user() ? -2 : -1, -2);
        outer.bottomMargin = dp(16);
        if (message.user()) {
            outer.gravity = Gravity.END;
            outer.setMarginStart(dp(36));
            prose.setBackground(shape(R.color.tint, 8, 0));
            prose.setPadding(dp(12), dp(8), dp(12), dp(8));
        }
        if (!message.quotes().isEmpty()) {
            int count = message.quotes().size();
            var summary = context.getResources().getQuantityString(R.plurals.quote_count, count, count);
            prose.addView(composer.quoteButton(summary, openQuotes));
        }
        for (RemotePages.Part part : message.parts()) {
            if ("".equals(part.text()) && !message.quotes().isEmpty()) continue;
            TextView piece = part.text() != null ? text(part.text(), 15, R.color.ink) :
                    text(part.failures() > 0 ? context.getString(R.string.tools_failed, part.tools(), part.failures())
                            : part.running() > 0 ? context.getString(R.string.tools_running, part.tools())
                            : context.getString(R.string.tools, part.tools()), 13, part.failures() > 0 ? R.color.danger : R.color.quiet);
            if (part.text() != null) {
                piece.setTextIsSelectable(true);
                if (quote != null) addQuoteAction(piece, message.user(), quote);
            }
            if (prose.getChildCount() > 0) piece.setPadding(0, dp(8), 0, 0);
            prose.addView(piece);
        }
        if (message.truncated()) {
            TextView notice = text(context.getText(R.string.message_truncated), 13, R.color.warning);
            notice.setPadding(0, dp(6), 0, 0);
            prose.addView(notice);
        }
        body.addView(prose, outer);
    }

    private void addQuoteAction(TextView text, boolean user, Consumer<RemoteComposer.Quote> quote) {
        text.setCustomSelectionActionModeCallback(new ActionMode.Callback() {
            private static final int QUOTE = 501;
            @Override public boolean onCreateActionMode(ActionMode mode, Menu menu) {
                selection = mode;
                menu.add(Menu.NONE, QUOTE, 0, R.string.quote_selection);
                return true;
            }
            @Override public boolean onPrepareActionMode(ActionMode mode, Menu menu) { return false; }
            @Override public boolean onActionItemClicked(ActionMode mode, MenuItem item) {
                if (item.getItemId() != QUOTE) return false;
                int start = Math.min(text.getSelectionStart(), text.getSelectionEnd());
                int end = Math.max(text.getSelectionStart(), text.getSelectionEnd());
                if (start >= 0 && end > start) quote.accept(new RemoteComposer.Quote(user, text.getText().subSequence(start, end).toString()));
                mode.finish();
                return true;
            }
            @Override public void onDestroyActionMode(ActionMode mode) { if (selection == mode) selection = null; }
        });
    }

    boolean selecting() { return selection != null; }
    void endSelection() { if (selection != null) selection.finish(); }
    void clearBody() { body.removeAllViews(); }
    boolean atEnd() { return !scroll.canScrollVertically(1); }
    int position() { return scroll.getScrollY(); }

    void restore(int offset) {
        int drawn = revision;
        scroll.post(() -> {
            if (drawn == revision) scroll.scrollTo(0, Math.min(offset, body.getHeight()));
        });
    }

    private void block(View child, int top, int bottom) {
        var size = new LinearLayout.LayoutParams(-1, -2);
        size.topMargin = dp(top);
        size.bottomMargin = dp(bottom);
        body.addView(child, size);
    }

    ImageButton iconButton(int icon, int label, Runnable invoke) {
        ImageButton button = new ImageButton(context);
        button.setImageResource(icon);
        button.setImageTintList(ColorStateList.valueOf(color(R.color.ink)));
        button.setScaleType(ImageView.ScaleType.CENTER);
        button.setContentDescription(context.getText(label));
        button.setTooltipText(context.getText(label));
        button.setLayoutParams(new LinearLayout.LayoutParams(dp(48), dp(48)));
        button.setBackground(target(R.color.surface, R.color.accent, 8));
        button.setOnClickListener(view -> invoke.run());
        return button;
    }

    private ImageView icon(int resource, int tint) {
        ImageView view = new ImageView(context);
        view.setImageResource(resource);
        view.setScaleType(ImageView.ScaleType.CENTER_INSIDE);
        view.setImageTintList(ColorStateList.valueOf(color(tint)));
        view.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        return view;
    }

    LinearLayout column() {
        LinearLayout layout = new LinearLayout(context);
        layout.setOrientation(LinearLayout.VERTICAL);
        return layout;
    }

    LinearLayout row() {
        LinearLayout layout = new LinearLayout(context);
        layout.setGravity(Gravity.CENTER_VERTICAL);
        return layout;
    }

    TextView text(CharSequence content, int size, int tint) {
        TextView view = new TextView(context);
        view.setText(content);
        view.setTextColor(color(tint));
        view.setTextSize(size);
        view.setLetterSpacing(0);
        view.setLineSpacing(dp(2), 1);
        return view;
    }

    void divider(LinearLayout parent) {
        View line = new View(context);
        line.setBackgroundColor(color(R.color.divider));
        parent.addView(line, new LinearLayout.LayoutParams(-1, dp(1)));
    }

    GradientDrawable shape(int fill, int radius, int stroke) {
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(color(fill));
        bg.setCornerRadius(dp(radius));
        if (stroke != 0) bg.setStroke(dp(2), color(stroke));
        return bg;
    }

    RippleDrawable target(int fill, int focus, int radius) {
        StateListDrawable states = new StateListDrawable();
        states.addState(new int[]{android.R.attr.state_focused}, shape(fill, radius, focus));
        states.addState(new int[]{}, shape(fill, radius, 0));
        return new RippleDrawable(ColorStateList.valueOf(color(focus) & 0x00ffffff | 0x26000000), states, null);
    }

    int dp(int size) { return Math.round(size * context.getResources().getDisplayMetrics().density); }
    int color(int id) { return context.getColor(id); }
}
