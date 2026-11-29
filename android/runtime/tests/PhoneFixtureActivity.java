package dev.nsgo.pideckv2.runtime.uitests;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;

/** A real application window owned by the disposable UI-test APK. */
public class PhoneFixtureActivity extends Activity {
    private Button action;
    private TextView count;
    private int clicks;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        LinearLayout content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        int inset = Math.round(220 * getResources().getDisplayMetrics().density);
        content.setPadding(16, inset, 16, 16);
        TextView window = new TextView(this);
        window.setText(this instanceof Other ? "Fixture Other" : "Fixture Main");
        content.addView(window);
        action = new Button(this);
        action.setAllCaps(false);
        action.setContentDescription("fixture-action");
        action.setText("Fixture action");
        content.addView(action);
        EditText input = new EditText(this);
        input.setContentDescription("fixture-input");
        input.setSingleLine(true);
        input.setShowSoftInputOnFocus(false);
        input.setText("before");
        content.addView(input);
        count = new TextView(this);
        count.setText("Fixture count = 0");
        content.addView(count);
        action.setOnClickListener(view -> count.setText("Fixture count = " + (++clicks)));
        setContentView(content);
        applyLabel(getIntent());
    }

    @Override public void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        applyLabel(intent);
    }

    private void applyLabel(Intent intent) {
        String label = intent.getStringExtra("label");
        if (label != null) action.setText(label);
    }

    /** Must be declared separately in the test manifest to create another real window. */
    public static class Other extends PhoneFixtureActivity { }
}
