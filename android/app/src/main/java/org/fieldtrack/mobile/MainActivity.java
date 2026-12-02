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
        content.setPadding(30, 30, 30, 30);
        scroll.addView(content);
        setContentView(scroll);
        status = new TextView(this);
        status.setText("FieldTrack GPS · Jornadas");
        content.addView(status);
        username = input("Usuario de FieldTrack", "", false);
        password = input("Contraseña de FieldTrack", "", true);
        login = new Button(this);
        login.setText("Cargar mis jornadas");
        content.addView(login);
        Button stop = new Button(this);
        stop.setText("Dejar de compartir ubicación");
        stop.setOnClickListener(v -> {
            stopService(new Intent(this, RouteService.class));
            status.setText("GPS detenido en este teléfono.");
        });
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
                    FieldTrackApi api = new FieldTrackApi(SERVER, user, passwordValue);
                    JSONObject profile = api.request("/api/mobile/login",
                            new JSONObject().put("username", user).put("password", passwordValue));
                    if (!"worker".equals(profile.optString("role"))) throw new IllegalArgumentException("Entra con una cuenta de trabajador.");
                    JSONArray rows = api.request("/api/mobile/shifts", null).getJSONArray("shifts");
                    runOnUiThread(() -> {
                        login.setEnabled(true);
                        status.setText("Elige una jornada con salida registrada.");
                        for (int i = 0; i < rows.length(); i++) {
                            JSONObject shift = rows.optJSONObject(i);
                            if (shift.isNull("started_at") || !shift.isNull("finished_at")) continue;
                            Button share = new Button(this);
                            share.setText("Compartir GPS · " + shift.optString("title"));
                            share.setOnClickListener(w -> share(api, shift.optInt("id")));
                            shifts.addView(share);
                        }
                        if (shifts.getChildCount() == 0) status.setText("Registra la salida en FieldTrack web y vuelve a cargar tus jornadas.");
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
        field.setText(value);
        content.addView(field);
        return field;
    }

    private void share(FieldTrackApi api, int shift) {
        Runnable launch = () -> {
            if (checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
                status.setText("Activa la ubicación precisa para iniciar el recorrido.");
                return;
            }
            Intent request = new Intent(this, RouteService.class);
            request.putExtra("origin", api.origin);
            request.putExtra("basic", api.basic);
            request.putExtra("cookie", api.cookie);
            request.putExtra("shift", shift);
            startForegroundService(request);
            status.setText("Buscando señal. Revisa la notificación. Cuando indique ubicación enviada, puedes bloquear la pantalla.");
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
