package com.example.trailcounter;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.view.View;
import android.widget.ProgressBar;
import android.widget.TextView;

import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.android.controller.ActivityController;
import org.robolectric.annotation.Config;
import org.robolectric.annotation.GraphicsMode;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 34, qualifiers = "w360dp-h640dp-mdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
public class TrailScreenshotTest {
    @Test
    public void renderTrailStates() throws IOException {
        try (ActivityController<MainActivity> screen = Robolectric.buildActivity(MainActivity.class).setup()) {
            capture(screen.get(), 0, "start");
            for (int step = 1; step <= 5; step++) {
                screen.get().findViewById(R.id.action).performClick();
                if (step == 3) {
                    screen.recreate();
                    capture(screen.get(), 3, "progress");
                }
            }
            capture(screen.get(), 5, "complete");
            screen.get().findViewById(R.id.action).performClick();
            ProgressBar progress = screen.get().findViewById(R.id.progress);
            assertEquals(0, progress.getProgress());
        }
    }

    private void capture(MainActivity activity, int count, String state) throws IOException {
        TextView status = activity.findViewById(R.id.status);
        ProgressBar progress = activity.findViewById(R.id.progress);
        assertEquals(count, progress.getProgress());
        assertEquals(count == 5 ? "Trail complete!" : "Checkpoint " + count + " of 5",
                status.getText().toString());

        View content = activity.findViewById(android.R.id.content);
        content.measure(View.MeasureSpec.makeMeasureSpec(360, View.MeasureSpec.EXACTLY),
                View.MeasureSpec.makeMeasureSpec(640, View.MeasureSpec.EXACTLY));
        content.layout(0, 0, 360, 640);
        Bitmap image = Bitmap.createBitmap(360, 640, Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(image);
        activity.getWindow().getDecorView().getBackground().setBounds(0, 0, 360, 640);
        activity.getWindow().getDecorView().getBackground().draw(canvas);
        content.draw(canvas);

        File directory = new File("build/screenshots");
        assertTrue(directory.isDirectory() || directory.mkdirs());
        try (FileOutputStream output = new FileOutputStream(new File(directory, state + ".png"))) {
            assertTrue(image.compress(Bitmap.CompressFormat.PNG, 100, output));
        } finally {
            image.recycle();
        }
    }
}
