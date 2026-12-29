package app.pideck.remote;

import android.content.Context;
import android.graphics.Typeface;
import android.text.SpannableStringBuilder;
import android.text.Spanned;
import android.text.style.ForegroundColorSpan;
import android.text.style.RelativeSizeSpan;
import android.text.style.StyleSpan;
import android.view.Gravity;
import android.widget.Button;

/** Name edits and asynchronous checks update separate lines of the same reconnect button. */
final class RecentButton extends Button {
    final String origin;
    private final Boolean loaded;
    private String name;
    private String check;

    RecentButton(Context context, String origin, Boolean loaded, String name) {
        super(context, null, android.R.attr.borderlessButtonStyle);
        this.origin = origin;
        this.loaded = loaded;
        setTag(origin);
        setAllCaps(false);
        setGravity(Gravity.START | Gravity.CENTER_VERTICAL);
        setTextColor(context.getColor(R.color.ink));
        setName(name);
    }

    void setCheck(String status) {
        check = status;
        render();
    }

    void setName(String value) {
        name = value;
        render();
    }

    private void render() {
        SpannableStringBuilder label = new SpannableStringBuilder();
        if (!name.isEmpty()) label.append(name, new StyleSpan(Typeface.BOLD), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE).append('\n');
        label.append(origin);
        if (check != null) appendStatus(label, check, R.color.muted);
        if (loaded != null) appendStatus(label, getContext().getString(loaded ? R.string.last_opened : R.string.last_failed),
                loaded ? R.color.muted : R.color.danger);
        setText(label);
    }

    private void appendStatus(SpannableStringBuilder label, String status, int color) {
        int start = label.length() + 1;
        label.append('\n').append(status);
        label.setSpan(new RelativeSizeSpan(0.9f), start, label.length(), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
        label.setSpan(new ForegroundColorSpan(getContext().getColor(color)), start, label.length(), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
    }
}
