package com.example.trailcounter;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

import android.app.UiAutomation;
import android.graphics.Bitmap;
import android.widget.ProgressBar;
import android.widget.TextView;

import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;

import org.junit.Test;
import org.junit.runner.RunWith;

import java.io.File;
import java.io.FileOutputStream;

@RunWith(AndroidJUnit4.class)
public class TrailTest {
    @Test
    public void completeTrailAndRestart() throws Exception {
        try (ActivityScenario<MainActivity> screen = ActivityScenario.launch(MainActivity.class)) {
            check(screen, 0);
            capture("start");
            for (int step = 1; step <= 5; step++) {
                screen.onActivity(activity -> activity.findViewById(R.id.action).performClick());
                check(screen, step);
                if (step == 3) {
                    screen.recreate();
                    check(screen, 3);
                    capture("progress");
                }
            }
            capture("complete");
            screen.onActivity(activity -> activity.findViewById(R.id.action).performClick());
            check(screen, 0);
        }
    }

    private void check(ActivityScenario<MainActivity> screen, int count) {
        screen.onActivity(activity -> {
            ProgressBar progress = activity.findViewById(R.id.progress);
            TextView status = activity.findViewById(R.id.status);
            TextView action = activity.findViewById(R.id.action);
            assertEquals(count, progress.getProgress());
            assertEquals(count == 5 ? "Trail complete!" : "Checkpoint " + count + " of 5",
                    status.getText().toString());
            assertEquals(count == 5 ? "Start again" : "Mark checkpoint", action.getText().toString());
        });
    }

    private void capture(String name) throws Exception {
        android.app.Instrumentation instrumentation = InstrumentationRegistry.getInstrumentation();
        UiAutomation ui = instrumentation.getUiAutomation();
        ui.waitForIdle(500, 15000);
        Bitmap image = ui.takeScreenshot();
        assertNotNull(image);
        File directory = instrumentation.getTargetContext().getFilesDir();
        try (FileOutputStream output = new FileOutputStream(new File(directory, name + ".png"))) {
            assertTrue(image.compress(Bitmap.CompressFormat.PNG, 100, output));
        } finally {
            image.recycle();
        }
    }
}
