package com.example.trailcounter;

import android.app.Activity;
import android.os.Bundle;
import android.widget.Button;
import android.widget.ProgressBar;
import android.widget.TextView;

public class MainActivity extends Activity {
    private static final int GOAL = 5;
    private int count;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        setContentView(R.layout.main);
        count = state == null ? 0 : state.getInt("count");
        ProgressBar progress = findViewById(R.id.progress);
        progress.setMax(GOAL);
        findViewById(R.id.action).setOnClickListener(view -> {
            count = count == GOAL ? 0 : count + 1;
            render();
        });
        render();
    }

    private void render() {
        ProgressBar progress = findViewById(R.id.progress);
        TextView status = findViewById(R.id.status);
        Button action = findViewById(R.id.action);
        progress.setProgress(count);
        status.setText(count == GOAL ? getString(R.string.finished)
                : getString(R.string.progress, count, GOAL));
        action.setText(count == GOAL ? R.string.restart : R.string.next);
    }

    @Override
    protected void onSaveInstanceState(Bundle state) {
        state.putInt("count", count);
        super.onSaveInstanceState(state);
    }
}
