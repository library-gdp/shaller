package app.shaller.mobile;

import android.Manifest;
import android.app.NotificationManager;
import android.content.BroadcastReceiver;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.verify.domain.DomainVerificationManager;
import android.content.pm.verify.domain.DomainVerificationUserState;
import android.net.Uri;
import android.os.Build;
import android.os.PersistableBundle;
import android.provider.MediaStore;
import android.util.Base64;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import com.google.firebase.FirebaseApp;
import com.google.firebase.messaging.FirebaseMessaging;
import java.io.IOException;
import java.io.OutputStream;
import java.util.regex.Pattern;

@CapacitorPlugin(name = "Device", permissions = {
    @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS })
})
public final class DevicePlugin extends Plugin {
    private final BroadcastReceiver refresh = new BroadcastReceiver() {
        @Override public void onReceive(Context context, Intent event) {
            registerDevice(null);
        }
    };

    @Override
    public void load() {
        ContextCompat.registerReceiver(getContext(), refresh, new IntentFilter(PushService.TOKEN_CHANGED),
            ContextCompat.RECEIVER_NOT_EXPORTED);
    }

    @Override
    protected void handleOnDestroy() {
        getContext().unregisterReceiver(refresh);
    }

    @PluginMethod
    public void origin(PluginCall call) {
        call.resolve(new JSObject().put("value", BuildConfig.ORIGIN));
    }

    @PluginMethod
    public void read(PluginCall call) {
        try {
            call.resolve(new JSObject().put("value", new SessionStore(getContext()).read()));
        } catch (Exception error) {
            call.reject("세션을 읽을 수 없습니다.");
        }
    }

    @PluginMethod
    public void write(PluginCall call) {
        try {
            new SessionStore(getContext()).write(call.getString("value"));
            call.resolve();
        } catch (Exception error) {
            call.reject("세션을 저장할 수 없습니다.");
        }
    }

    static boolean validLink(String link) {
        return link != null && link.matches(Pattern.quote(BuildConfig.ORIGIN) + "/#(recovery|invite)=[A-Za-z0-9_-]{43}");
    }

    private boolean verified() {
        try {
            var manager = getContext().getSystemService(DomainVerificationManager.class);
            var state = manager.getDomainVerificationUserState(getContext().getPackageName());
            String host = Uri.parse(BuildConfig.ORIGIN).getHost();
            return state != null && state.isLinkHandlingAllowed()
                && state.getHostToStateMap().getOrDefault(host, 0) == DomainVerificationUserState.DOMAIN_STATE_VERIFIED;
        } catch (Exception unavailable) {
            return false;
        }
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        String link = intent.getDataString();
        String id = intent.getStringExtra("id");
        intent.setData(null);
        intent.removeExtra("id");
        if (Intent.ACTION_VIEW.equals(intent.getAction())) {
            if (validLink(link) && verified()) emit("link", link);
        } else if (PushService.validId(id)) {
            emit("inbox", id);
        }
    }

    private void emit(String name, String value) {
        notifyListeners(name, new JSObject().put("value", value), true);
    }

    @Override
    protected void handleOnResume() {
        registerDevice(null);
    }

    @PluginMethod
    public void push(PluginCall call) {
        if (Build.VERSION.SDK_INT >= 33 && !notificationsEnabled() && !FirebaseApp.getApps(getContext()).isEmpty()) {
            requestPermissionForAlias("notifications", call, "registerDevice");
        } else {
            registerDevice(call);
        }
    }

    private boolean notificationsEnabled() {
        return getContext().getSystemService(NotificationManager.class).areNotificationsEnabled();
    }

    @PermissionCallback
    private void registerDevice(PluginCall call) {
        if (!notificationsEnabled() || FirebaseApp.getApps(getContext()).isEmpty()) {
            emit("device", "");
            if (call != null) call.resolve(new JSObject().put("enabled", false));
            return;
        }
        FirebaseMessaging.getInstance().getToken().addOnCompleteListener(task -> {
            boolean enabled = notificationsEnabled() && task.isSuccessful();
            if (enabled) emit("device", task.getResult());
            if (call != null) call.resolve(new JSObject().put("enabled", enabled));
        });
    }

    @PluginMethod
    public void open(PluginCall call) {
        Uri uri = Uri.parse(call.getString("url", ""));
        if (!"https".equals(uri.getScheme()) || uri.getHost() == null || uri.getUserInfo() != null) {
            call.reject("잘못된 링크입니다.");
            return;
        }
        try {
            getActivity().startActivity(new Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE));
            call.resolve();
        } catch (Exception unavailable) {
            call.reject("링크를 열 수 없습니다.");
        }
    }

    @PluginMethod
    public void share(PluginCall call) {
        String url = call.getString("url", "");
        if (!validLink(url) || !url.startsWith(BuildConfig.ORIGIN + "/#invite=")) {
            call.reject("잘못된 초대 링크입니다.");
            return;
        }
        try {
            Intent send = new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, url);
            getActivity().startActivity(Intent.createChooser(send, "초대 링크 공유"));
            call.resolve();
        } catch (Exception unavailable) {
            call.reject("링크를 공유할 수 없습니다.");
        }
    }

    @PluginMethod
    public void copy(PluginCall call) {
        ClipData clip = ClipData.newPlainText("Shaller", call.getString("text", ""));
        PersistableBundle extras = new PersistableBundle();
        extras.putBoolean("android.content.extra.IS_SENSITIVE", true);
        clip.getDescription().setExtras(extras);
        getContext().getSystemService(ClipboardManager.class).setPrimaryClip(clip);
        call.resolve();
    }

    @PluginMethod
    public void save(PluginCall call) {
        var resolver = getContext().getContentResolver();
        Uri item = null;
        try {
            byte[] bytes = Base64.decode(call.getString("content", ""), Base64.NO_WRAP);
            if (bytes.length == 0 || bytes.length > 10 * 1024 * 1024) throw new IOException();
            ContentValues values = new ContentValues();
            values.put(MediaStore.Downloads.DISPLAY_NAME, call.getString("name", "Shaller"));
            values.put(MediaStore.Downloads.IS_PENDING, 1);
            item = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
            if (item == null) throw new IOException();
            try (OutputStream stream = resolver.openOutputStream(item)) {
                if (stream == null) throw new IOException();
                stream.write(bytes);
            }
            values.clear();
            values.put(MediaStore.Downloads.IS_PENDING, 0);
            if (resolver.update(item, values, null, null) != 1) throw new IOException();
            call.resolve();
        } catch (Exception failed) {
            if (item != null) resolver.delete(item, null, null);
            call.reject("다운로드 폴더에 자료를 저장할 수 없습니다.");
        }
    }
}
