package app.shaller.mobile;

import android.content.Intent;
import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle state) {
        // Capacitor caches the initial intent URI. Keep login secrets out of that cache.
        Intent launch = getIntent();
        setIntent(new Intent());
        registerPlugin(DevicePlugin.class);
        super.onCreate(state);
        if (state == null && (launch.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) == 0) {
            onNewIntent(launch);
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(new Intent());
    }
}
