package com.snapfind.ai;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.util.Log;

public class BootReceiver extends BroadcastReceiver {

    private static final String TAG = "SnapFindBootReceiver";

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent != null) {
            String action = intent.getAction();
            Log.d(TAG, "BootReceiver received action: " + action);

            if (Intent.ACTION_BOOT_COMPLETED.equals(action) || Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)) {
                Log.d(TAG, "Device rebooted or package replaced. Restarting SnapFind background services...");

                // Android 15+ prohibits starting a dataSync foreground service directly
                // from BOOT_COMPLETED. Schedule WorkManager instead; it may resume
                // permitted work when the system grants an execution window.
                // Schedule WorkManager task with constraints
                try {
                    ScreenshotWorker.schedulePeriodicWork(context);
                } catch (Exception e) {
                    Log.e(TAG, "Failed to schedule WorkManager task on boot:", e);
                }
            }
        }
    }
}
