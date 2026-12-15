package com.pideck.mobile;

import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // Must run before super.onCreate: BridgeActivity consumes the registered plugin list
        // while it builds the bridge.
        registerPlugin(AppUpdaterPlugin.class);
        registerPlugin(RelayHttpPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
    }
}
