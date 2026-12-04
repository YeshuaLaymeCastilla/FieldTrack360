package org.fieldtrack.mobile;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.IBinder;
import android.os.BatteryManager;
import android.os.Looper;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.JSONArray;
import org.json.JSONObject;

public final class RouteService extends Service implements LocationListener {
    private static final String CHANNEL = "fieldtrack_route";
    private static final String VISITS = "fieldtrack_visit_bell_v2";
    private static final String STOP = "org.fieldtrack.mobile.STOP";
    private static final int NOTIFICATION = 12;
    private final ScheduledExecutorService network = Executors.newSingleThreadScheduledExecutor();
    private final ArrayDeque<JSONObject> queue = new ArrayDeque<>();
    private final AtomicBoolean ended = new AtomicBoolean();
    private LocationManager locationManager;
    private FieldTrackApi api;
    private String username;
    private String password;
    private int shiftId;
    private volatile long lastFix;
    private volatile boolean lastMocked;
    private long lastPing;
    private long lastGpsFix;

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && STOP.equals(intent.getAction())) {
            stopSelf();
            return START_NOT_STICKY;
        }
        if (api != null) return START_NOT_STICKY;
        if (intent == null || intent.getStringExtra("origin") == null) {
            stopSelf();
            return START_NOT_STICKY;
        }
        NotificationManager notifications = getSystemService(NotificationManager.class);
        notifications.createNotificationChannel(new NotificationChannel(CHANNEL, "Seguimiento GPS",
                NotificationManager.IMPORTANCE_LOW));
        NotificationChannel visits = new NotificationChannel(VISITS, "Avisos de entrada y salida",
                NotificationManager.IMPORTANCE_HIGH);
        visits.setSound(android.net.Uri.parse("android.resource://"+getPackageName()+"/raw/route_chime"),
                new android.media.AudioAttributes.Builder()
                        .setUsage(android.media.AudioAttributes.USAGE_NOTIFICATION).build());
        notifications.createNotificationChannel(visits);
        startForeground(NOTIFICATION, notification("Esperando una lectura GPS."));
        shiftId = intent.getIntExtra("shift",0);
        username = intent.getStringExtra("username");
        password = intent.getStringExtra("password");
        intent.removeExtra("password");
        api = FieldTrackApi.authenticated(intent.getStringExtra("origin"),intent.getStringExtra("basic"),
                intent.getStringExtra("cookie"));
        locationManager = getSystemService(LocationManager.class);
        if (checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
            update("Permite la ubicación precisa para compartir.");
            return START_NOT_STICKY;
        }
        boolean gps = subscribe(LocationManager.GPS_PROVIDER);
        boolean networkLocation = subscribe(LocationManager.NETWORK_PROVIDER);
        if (!gps && !networkLocation) {
            update("Activa Ubicación en los ajustes del teléfono.");
        } else if (!gps) {
            update("GPS no disponible. Buscando una ubicación aproximada.");
        } else {
            update("Buscando señal GPS. Prueba en una zona abierta.");
        }
        network.scheduleWithFixedDelay(this::flush,0,1,TimeUnit.SECONDS);
        return START_NOT_STICKY;
    }

    private boolean subscribe(String provider) {
        try {
            if (!locationManager.isProviderEnabled(provider)) return false;
            locationManager.requestLocationUpdates(provider,1000,0,this,Looper.getMainLooper());
            return true;
        } catch (IllegalArgumentException | SecurityException ignored) {
            return false;
        }
    }

    @Override public void onProviderEnabled(String provider) {}
    @Override public void onProviderDisabled(String provider) { update("Se desactivó una fuente de ubicación."); }
    @Override public void onStatusChanged(String provider, int state, android.os.Bundle extras) {}

    @Override public void onLocationChanged(Location location) {
        long captured = location.getTime();
        if (ended.get() || !location.hasAccuracy() || captured - lastFix < 950) return;
        if (LocationManager.NETWORK_PROVIDER.equals(location.getProvider()) &&
                captured - lastGpsFix < 15000) return;
        if (LocationManager.GPS_PROVIDER.equals(location.getProvider())) lastGpsFix = captured;
        lastMocked=android.os.Build.VERSION.SDK_INT>=31 ? location.isMock() : location.isFromMockProvider();
        lastFix = captured;
        try {
            JSONObject fix = new JSONObject()
                    .put("lat",location.getLatitude()).put("lon",location.getLongitude())
                    .put("accuracy",location.getAccuracy()).put("captured_at_ms",captured).put("mocked",lastMocked);
            if (location.hasSpeed() && location.getSpeed() >= 0 && location.getSpeed() <= 125) {
                fix.put("speed_mps", location.getSpeed());
            }
            BatteryManager manager = getSystemService(BatteryManager.class);
            if (manager != null) {
                int level = manager.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY);
                if (level >= 0 && level <= 100) fix.put("battery_pct", level);
            }
            synchronized (queue) {
                if (queue.size() >= 1800) queue.removeFirst();
                queue.addLast(fix);
            }
        } catch (Exception ignored) {
            // Ignore malformed fixes reported by the operating system.
        }
    }

    private void flush() {
        if (ended.get()) return;
        ArrayList<JSONObject> batch = new ArrayList<>();
        synchronized (queue) {
            for (JSONObject fix : queue) {
                batch.add(fix);
                if (batch.size() == 100) break;
            }
        }
        try {
            if (batch.isEmpty()) {
                long now=android.os.SystemClock.elapsedRealtime();
                if (now-lastPing<5000) return;
                lastPing=now;
                boolean fresh=System.currentTimeMillis()-lastFix<15000;
                String state=fresh ? (lastMocked ? "mocked" : "online") : "no_gps";
                api.requestWithRenewal("/api/mobile/tracking/"+shiftId+"/heartbeat",
                        new JSONObject().put("state",state),username,password);
                if (!fresh) update("Conectado · esperando una lectura GPS reciente.");
                return;
            }
            JSONObject response = api.requestWithRenewal("/api/mobile/tracking/" + shiftId + "/positions",
                    new JSONObject().put("points",new JSONArray(batch)),username,password);
            notifyTransitions(response.optJSONArray("transitions"));
            long sentThrough = batch.get(batch.size() - 1).getLong("captured_at_ms");
            synchronized (queue) {
                while (!queue.isEmpty() && queue.peekFirst().optLong("captured_at_ms") <= sentThrough) queue.removeFirst();
            }
            JSONObject latest=batch.get(batch.size()-1);
            if (!ended.get()) update(latest.optBoolean("mocked") ?
                    "Ubicación simulada detectada. Punto descartado." :
                    "Ubicación enviada · precisión ±"+Math.round(latest.getDouble("accuracy"))+" m.");
        } catch (FieldTrackApi.HttpFailure failure) {
            if (failure.status == 401 || failure.status == 404 || failure.status == 409) stopSelf();
            else if (!ended.get()) update("Error de conexión. Reintentando.");
        } catch (Exception error) {
            if (!ended.get()) update("Sin conexión. Guardando lecturas temporalmente.");
        }
    }

    private void notifyTransitions(JSONArray transitions) {
        if (transitions == null || ended.get()) return;
        if (android.os.Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED) return;
        var seen = getSharedPreferences("geofence-alerts", MODE_PRIVATE);
        var changes = seen.edit();
        long cutoff = System.currentTimeMillis() - 86400000L;
        for (var entry : seen.getAll().entrySet()) {
            if (entry.getValue() instanceof Long && (Long) entry.getValue() < cutoff) changes.remove(entry.getKey());
        }
        var notifier = getSystemService(NotificationManager.class);
        var formatter = new java.text.SimpleDateFormat("dd/MM/yyyy HH:mm:ss", new java.util.Locale("es","PE"));
        formatter.setTimeZone(java.util.TimeZone.getTimeZone("America/Lima"));
        for (int i=0;i<transitions.length();i++) {
            JSONObject event=transitions.optJSONObject(i);
            if (event == null) continue;
            String id=event.optString("id");
            long when=event.optLong("at_ms");
            if (id.isEmpty() || when < cutoff || seen.contains(id)) continue;
            String title="entry".equals(event.optString("kind")) ? "Llegada registrada" : "Salida registrada";
            String description=event.optString("name") + " · " + formatter.format(new java.util.Date(when));
            notifier.notify(id, 38, new Notification.Builder(this,VISITS)
                    .setSmallIcon(android.R.drawable.ic_menu_mylocation).setContentTitle(title)
                    .setContentText(description).setStyle(new Notification.BigTextStyle().bigText(description))
                    .setWhen(when).setAutoCancel(true).build());
            changes.putLong(id,when);
        }
        changes.apply();
    }

    private void update(String text) {
        getSystemService(NotificationManager.class).notify(NOTIFICATION,notification(text));
    }

    private Notification notification(String text) {
        int flags = PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT;
        PendingIntent stop = PendingIntent.getService(this,1,new Intent(this,RouteService.class).setAction(STOP),flags);
        PendingIntent open = PendingIntent.getActivity(this,2,new Intent(this,MainActivity.class),flags);
        return new Notification.Builder(this,CHANNEL)
                .setSmallIcon(android.R.drawable.ic_menu_mylocation)
                .setContentTitle("FieldTrack comparte tu ubicación")
                .setContentText(text).setContentIntent(open).setOngoing(true).setOnlyAlertOnce(true)
                .addAction(new Notification.Action.Builder(null,"Detener",stop).build()).build();
    }

    @Override public void onTaskRemoved(Intent rootIntent) {
        stopSelf();
        super.onTaskRemoved(rootIntent);
    }

    @Override public void onDestroy() {
        ended.set(true);
        if (locationManager != null) locationManager.removeUpdates(this);
        synchronized (queue) { queue.clear(); }
        if (api != null) network.execute(() -> {
            try { api.requestWithRenewal("/api/mobile/tracking/" + shiftId + "/stop",new JSONObject(),username,password); }
            catch (Exception ignored) { /* The supervisor view marks the fix as stale. */ }
        });
        network.shutdown();
        stopForeground(STOP_FOREGROUND_REMOVE);
        getSystemService(NotificationManager.class).cancel(NOTIFICATION);
        super.onDestroy();
    }

    @Override public IBinder onBind(Intent intent) { return null; }
}

