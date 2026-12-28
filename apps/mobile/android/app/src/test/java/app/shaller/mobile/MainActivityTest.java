package app.shaller.mobile;

import static org.junit.Assert.*;
import static org.robolectric.Shadows.shadowOf;

import android.content.Intent;
import android.content.pm.PackageInfo;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.net.Uri;
import android.view.View;
import android.webkit.WebView;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import java.io.File;
import java.io.FileOutputStream;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;
import org.robolectric.annotation.GraphicsMode;
import org.robolectric.shadows.ShadowWebView;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 35, qualifiers = "w390dp-h844dp-port-xhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
public class MainActivityTest {
    @Test public void acceptsOnlyConfiguredFragmentLinksAndInboxIds() {
        String token = "a".repeat(43);
        String suffix = "/#recovery=" + token;
        assertTrue(DevicePlugin.validLink(BuildConfig.ORIGIN + suffix));
        assertTrue(DevicePlugin.validLink(BuildConfig.ORIGIN + "/#invite=" + token));
        assertFalse(DevicePlugin.validLink(BuildConfig.ORIGIN + ".evil.example" + suffix));
        assertFalse(DevicePlugin.validLink(BuildConfig.ORIGIN + "/?recovery=" + token));
        assertFalse(DevicePlugin.validLink(BuildConfig.ORIGIN + suffix + "x"));
        assertTrue(PushService.validId("123"));
        assertFalse(PushService.validId("-1"));
        assertFalse(PushService.validId("/members/12"));
    }

    private static void configureWebView() {
        PackageInfo provider = new PackageInfo();
        provider.packageName = "com.google.android.webview";
        provider.versionName = "139.0.0";
        ShadowWebView.setCurrentWebViewPackage(provider);
    }

    @Test public void sharesTheSameInvitationButNeverARecoveryLink() {
        configureWebView();
        try (var controller = Robolectric.buildActivity(MainActivity.class).setup()) {
            MainActivity activity = controller.get();
            DevicePlugin plugin = (DevicePlugin) activity.getBridge().getPlugin("Device").getInstance();
            String token = "a".repeat(43);
            String invite = BuildConfig.ORIGIN + "/#invite=" + token;
            for (int i = 0; i < 2; i++) {
                plugin.share(new PluginCall(null, "Device", "1", "share", new JSObject().put("url", invite)) {
                    @Override public void resolve() {}
                    @Override public void reject(String message) { fail(message); }
                });
                Intent chooser = shadowOf(activity).getNextStartedActivity();
                assertEquals(Intent.ACTION_CHOOSER, chooser.getAction());
                Intent send = chooser.getParcelableExtra(Intent.EXTRA_INTENT, Intent.class);
                assertEquals(Intent.ACTION_SEND, send.getAction());
                assertEquals("text/plain", send.getType());
                assertEquals(invite, send.getStringExtra(Intent.EXTRA_TEXT));
            }
            JSObject data = new JSObject().put("url", BuildConfig.ORIGIN + "/#recovery=" + token);
            plugin.share(new PluginCall(null, "Device", "2", "share", data) {
                @Override public void resolve() { fail("Recovery links must not be shared as invitations"); }
                @Override public void reject(String message) {}
            });
            assertNull(shadowOf(activity).getNextStartedActivity());
        }
    }

    @Test public void coldStartDiscardsLaunchSecretAndLoadsLocalApp() throws Exception {
        configureWebView();
        Uri link = Uri.parse(BuildConfig.ORIGIN + "/#invite=" + "b".repeat(43));
        try (var controller = Robolectric.buildActivity(MainActivity.class,
                new Intent(Intent.ACTION_VIEW, link)).setup()) {
            MainActivity activity = controller.get();
            assertNull(activity.getIntent().getData());
            assertNull(activity.getBridge().getIntentUri());
            WebView web = activity.getBridge().getWebView();
            assertEquals("https://localhost", web.getUrl());
            View root = activity.findViewById(android.R.id.content);
            root.measure(View.MeasureSpec.makeMeasureSpec(780, View.MeasureSpec.EXACTLY),
                View.MeasureSpec.makeMeasureSpec(1688, View.MeasureSpec.EXACTLY));
            root.layout(0, 0, 780, 1688);
            Bitmap image = Bitmap.createBitmap(780, 1688, Bitmap.Config.ARGB_8888);
            root.draw(new Canvas(image));
            File output = new File("build/screenshots/launch.png");
            output.getParentFile().mkdirs();
            try (var stream = new FileOutputStream(output)) {
                assertTrue(image.compress(Bitmap.CompressFormat.PNG, 100, stream));
            }
        }
    }
}
