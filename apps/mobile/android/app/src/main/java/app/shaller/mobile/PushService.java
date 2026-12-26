package app.shaller.mobile;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Intent;
import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;

public final class PushService extends FirebaseMessagingService {
    static final String TOKEN_CHANGED = "app.shaller.mobile.TOKEN_CHANGED";

    @Override
    public void onNewToken(String token) {
        // The app also asks FCM for the current token on resume.
        sendBroadcast(new Intent(TOKEN_CHANGED).setPackage(getPackageName()));
    }

    @Override
    public void onMessageReceived(RemoteMessage message) {
        // FCM displays background notifications itself. Use the same tag for foreground delivery.
        String id = message.getData().get("id");
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (!validId(id) || !manager.areNotificationsEnabled()) return;
        manager.createNotificationChannel(new NotificationChannel(
            "study", "스터디 알림", NotificationManager.IMPORTANCE_DEFAULT));
        Intent tap = new Intent(this, MainActivity.class).setIdentifier(id).putExtra("id", id);
        PendingIntent open = PendingIntent.getActivity(this, 0, tap,
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        manager.notify(id, 0, new Notification.Builder(this, "study")
            .setSmallIcon(R.drawable.book)
            .setContentTitle("Shaller")
            .setContentText("새 알림이 있습니다.")
            .setAutoCancel(true)
            .setContentIntent(open)
            .build());
    }

    static boolean validId(String value) {
        return value != null && value.matches("[1-9][0-9]{0,18}");
    }
}
