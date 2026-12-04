package org.fieldtrack.mobile;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;
import android.text.InputType;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import java.util.ArrayList;
import org.json.JSONArray;
import org.json.JSONObject;

public final class MainActivity extends Activity {
    private LinearLayout content;
    private TextView status;
    private EditText username, password;
    private Button login;
    private static final String SERVER = "https://errand-broker-unviable.ngrok-free.dev";
    private Runnable pendingPermission;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        ScrollView scroll = new ScrollView(this);
        content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setPadding(38, 46, 38, 38);
        content.setBackground(new android.graphics.drawable.GradientDrawable(
                android.graphics.drawable.GradientDrawable.Orientation.TR_BL,
                new int[]{0xff19394a,0xff101b2c,0xff0c1421}));
        scroll.setFillViewport(true);
        scroll.addView(content);
        setContentView(scroll);
        status = new TextView(this);
        TextView heading = new TextView(this);
        heading.setText("FieldTrack GPS");
        heading.setTextSize(30);
        heading.setTextColor(0xffeaf9ff);
        heading.setTypeface(null, android.graphics.Typeface.BOLD);
        heading.setPadding(0,0,0,14);
        content.addView(heading);
        status.setText("Entra para ver tus jornadas.");
        status.setTextColor(0xffb0c5d5);
        status.setPadding(0,0,0,18);
        content.addView(status);
        username = input("Usuario de FieldTrack", "", false);
        password = input("Contraseña de FieldTrack", "", true);
        login = new Button(this);
        login.setText("Ver mis jornadas");
        login.setBackgroundTintList(android.content.res.ColorStateList.valueOf(0xff185e58));
        login.setTextColor(0xffffffff);
        content.addView(login);
        Button stop = new Button(this);
        stop.setText("Dejar de compartir ubicación");
        stop.setOnClickListener(v -> {
            stopService(new Intent(this, RouteService.class));
            status.setText("GPS detenido en este teléfono.");
        });
        styleSecondary(stop);
        content.addView(stop);
        LinearLayout shifts = new LinearLayout(this);
        shifts.setOrientation(LinearLayout.VERTICAL);
        content.addView(shifts);
        login.setOnClickListener(v -> {
            login.setEnabled(false);
            shifts.removeAllViews();
            String user = username.getText().toString().trim();
            String passwordValue = password.getText().toString();
            new Thread(() -> {
                try {
                    FieldTrackApi api = new FieldTrackApi(SERVER, user, BuildConfig.DEMO_GATE.isEmpty() ? passwordValue : BuildConfig.DEMO_GATE);
                    JSONObject profile = api.login(user,passwordValue);
                    if (!"worker".equals(profile.optString("role"))) throw new IllegalArgumentException("Entra con una cuenta de trabajador.");
                    JSONArray rows = api.request("/api/mobile/shifts", null).getJSONArray("shifts");
                    runOnUiThread(() -> {
                        login.setEnabled(true);
                        status.setText("Elige una jornada para comenzar o compartir ubicación.");
                        for (int i = 0; i < rows.length(); i++) {
                            JSONObject shift = rows.optJSONObject(i);
                            if (!shift.isNull("finished_at")) continue;
                            boolean active = !shift.isNull("started_at");
                            Button share = new Button(this);
                            String day = shift.optString("planned_start").split("T", 2)[0];
                            share.setText((active ? "Compartir GPS" : "Comenzar ruta") + " · " + day + "\n" + shift.optString("title"));
                            styleSecondary(share);
                            int id = shift.optInt("id");
                            share.setOnClickListener(w -> {
                                if (active) {
                                    share(api,id,false,user,passwordValue);
                                } else if (new java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.ROOT) {{
                                    setTimeZone(java.util.TimeZone.getTimeZone("America/Lima"));
                                }}.format(new java.util.Date()).equals(day)) {
                                    share(api,id,true,user,passwordValue);
                                } else {
                                    status.setText("Esta jornada está programada para " + day + ".");
                                }
                            });
                            shifts.addView(share);
                        }
                        if (shifts.getChildCount() == 0) status.setText("No tienes jornadas abiertas para comenzar.");
                    });
                } catch (Exception error) {
                    runOnUiThread(() -> {
                        login.setEnabled(true);
                        status.setText("No se pudo conectar. " + error.getMessage());
                    });
                }
            }).start();
        });
    }

    private EditText input(String hint, String value, boolean secret) {
        EditText field = new EditText(this);
        field.setSingleLine(true);
        if (secret) field.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        field.setHint(hint);
        field.setTextColor(0xffedf7fc);
        field.setHintTextColor(0xffa5b9cb);
        field.setBackground(glass(0x8024364e));
        field.setPadding(22,16,22,16);
        LinearLayout.LayoutParams fieldSpace = new LinearLayout.LayoutParams(-1,-2);
        fieldSpace.setMargins(0,0,0,12);
        field.setLayoutParams(fieldSpace);
        field.setText(value);
        content.addView(field);
        return field;
    }

    private android.graphics.drawable.GradientDrawable glass(int fill) {
        var shape = new android.graphics.drawable.GradientDrawable();
        shape.setColor(fill);
        shape.setCornerRadius(24);
        shape.setStroke(1,0xff527089);
        return shape;
    }

    private void styleSecondary(Button button) {
        button.setAllCaps(false);
        button.setTextColor(0xffeaf9ff);
        button.setBackground(glass(0xb32a3e56));
        button.setPadding(18,14,18,14);
        LinearLayout.LayoutParams spacing = new LinearLayout.LayoutParams(-1,-2);
        spacing.setMargins(0,6,0,6);
        button.setLayoutParams(spacing);
    }

    private void share(FieldTrackApi api, int shift, boolean registerStart, String user, String pass) {
        Runnable launch = () -> {
            if (checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
                status.setText("Activa la ubicación precisa para iniciar el recorrido.");
                return;
            }
            Runnable launchService = () -> {
            Intent request = new Intent(this, RouteService.class);
            request.putExtra("origin", api.origin);
            request.putExtra("basic", api.basic);
            request.putExtra("cookie", api.cookie);
            request.putExtra("username", user);
            request.putExtra("password", pass);
            request.putExtra("shift", shift);
            startForegroundService(request);
            status.setText("Buscando señal. Cuando la notificación diga ubicación enviada, puedes bloquear la pantalla.");
            };
            if (!registerStart) launchService.run();
            else {
                status.setText("Registrando salida…");
                new Thread(() -> {
                    try {
                        api.requestWithRenewal("/api/mobile/shifts/" + shift + "/start",new JSONObject(),user,pass);
                        runOnUiThread(launchService);
                    } catch (Exception error) {
                        runOnUiThread(() -> status.setText("No se pudo registrar la salida. " + error.getMessage()));
                    }
                }).start();
            }
        };
        ArrayList<String> permissions = new ArrayList<>();
        if (checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
            permissions.add(Manifest.permission.ACCESS_FINE_LOCATION);
            permissions.add(Manifest.permission.ACCESS_COARSE_LOCATION);
        }
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED) permissions.add(Manifest.permission.POST_NOTIFICATIONS);
        if (permissions.isEmpty()) launch.run();
        else {
            pendingPermission = launch;
            requestPermissions(permissions.toArray(new String[0]), 1);
        }
    }

    @Override public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(code, permissions, results);
        if (code == 1 && pendingPermission != null) {
            Runnable launch = pendingPermission;
            pendingPermission = null;
            launch.run();
        }
    }
}
