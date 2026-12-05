package org.fieldtrack.mobile;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.text.InputType;
import android.view.Gravity;
import android.webkit.CookieManager;
import android.webkit.HttpAuthHandler;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import org.json.JSONObject;

public final class MainActivity extends Activity {
    private static final String SERVER = "https://errand-broker-unviable.ngrok-free.dev";
    private static final String MARKER = "fieldtrack_android=1; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=31536000";
    private WebView web;
    private FieldTrackApi api;
    private String account;
    private String passwordInMemory;
    private Runnable pendingPermission;
    private ValueCallback<Uri[]> upload;
    private Uri capturedPhoto;
    private boolean starting;
    private boolean foreground;
    private long nextRouteCheck;
    private final android.os.Handler routeChecks=new android.os.Handler(android.os.Looper.getMainLooper());
    private boolean answeredChallenge;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        account=getPreferences(MODE_PRIVATE).getString("account","");
        String cookies=CookieManager.getInstance().getCookie(SERVER);
        if (!account.isEmpty() && cookies!=null && cookies.contains("fieldtrack_session=")) {
            try {
                api=new FieldTrackApi(SERVER,account,BuildConfig.DEMO_GATE);
                api.cookie=cookiePair(cookies);
                showWorkspace();
                return;
            } catch (Exception ignored) { /* Request a new session below. */ }
        }
        showLogin(false);
    }

    private String cookiePair(String cookies) {
        if (cookies==null) return null;
        for (String pair:cookies.split(";")) {
            String trimmed=pair.trim();
            if (trimmed.startsWith("fieldtrack_session=")) return trimmed;
        }
        return null;
    }

    private int dp(int value) {
        return Math.round(value*getResources().getDisplayMetrics().density);
    }

    private void setScreen(android.view.View screen) {
        var layout=new android.widget.FrameLayout(this);
        layout.addView(screen,new android.widget.FrameLayout.LayoutParams(-1,-1));
        setContentView(layout);
        if (Build.VERSION.SDK_INT>=35) {
            layout.setOnApplyWindowInsetsListener((view,insets)->{
                var bars=insets.getInsets(android.view.WindowInsets.Type.systemBars()
                        | android.view.WindowInsets.Type.displayCutout()
                        | android.view.WindowInsets.Type.ime());
                view.setPadding(bars.left,bars.top,bars.right,bars.bottom);
                return android.view.WindowInsets.CONSUMED;
            });
            layout.requestApplyInsets();
        }
    }

    private void showLogin(boolean clearSession) {
        if (clearSession) {
            stopService(new Intent(this,RouteService.class));
            getPreferences(MODE_PRIVATE).edit().remove("account").apply();
            CookieManager.getInstance().setCookie(SERVER,"fieldtrack_session=; Max-Age=0; Path=/; Secure");
            CookieManager.getInstance().flush();
            api=null;
            passwordInMemory=null;
        }
        if (web!=null) {
            setContentView(new android.view.View(this));
            web.destroy();
            web=null;
        }
        var scroll=new ScrollView(this);
        scroll.setFillViewport(true);
        var column=new LinearLayout(this);
        column.setGravity(Gravity.CENTER_VERTICAL);
        column.setOrientation(LinearLayout.VERTICAL);
        column.setPadding(dp(26),dp(36),dp(26),dp(36));
        column.setBackground(new GradientDrawable(GradientDrawable.Orientation.TR_BL,
                new int[]{0xff54252f,0xff23171f,0xff161014}));
        scroll.addView(column);
        var company=new TextView(this);
        company.setText("logistics one");
        company.setTextColor(0xffff9ca5);
        company.setTypeface(null,Typeface.BOLD);
        company.setTextSize(18);
        column.addView(company);
        var title=new TextView(this);
        title.setText("FieldTrack");
        title.setTypeface(null,Typeface.BOLD);
        title.setTextColor(Color.WHITE);
        title.setTextSize(36);
        column.addView(title);
        var status=new TextView(this);
        status.setText("Ingresa con tu cuenta de trabajador.");
        status.setTextColor(0xfff0c9d0);
        status.setPadding(0,dp(8),0,dp(20));
        column.addView(status);
        var username=new EditText(this);
        username.setSingleLine();
        username.setHint("Usuario");
        username.setInputType(InputType.TYPE_CLASS_TEXT|InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD);
        column.addView(username);
        var password=new EditText(this);
        password.setSingleLine();
        password.setHint("Contraseña");
        password.setInputType(InputType.TYPE_CLASS_TEXT|InputType.TYPE_TEXT_VARIATION_PASSWORD);
        column.addView(password);
        var login=new Button(this);
        login.setText("Iniciar sesión");
        login.setAllCaps(false);
        login.setTextColor(Color.WHITE);
        login.setBackgroundTintList(android.content.res.ColorStateList.valueOf(0xffad2638));
        column.addView(login);
        setScreen(scroll);
        login.setOnClickListener(view->{
            String user=username.getText().toString().trim().toLowerCase(java.util.Locale.ROOT);
            String secret=password.getText().toString();
            if (user.isEmpty() || secret.isEmpty()) { status.setText("Completa los dos campos."); return; }
            login.setEnabled(false);
            status.setText("Abriendo FieldTrack…");
            new Thread(()->{
                try {
                    FieldTrackApi candidate=new FieldTrackApi(SERVER,user,BuildConfig.DEMO_GATE);
                    candidate.login(user,secret);
                    runOnUiThread(()->{
                        account=user;
                        api=candidate;
                        passwordInMemory=secret;
                        getPreferences(MODE_PRIVATE).edit().putString("account",user).apply();
                        password.getText().clear();
                        showWorkspace();
                    });
                } catch (Exception error) {
                    runOnUiThread(()->{
                        login.setEnabled(true);
                        status.setText("No se pudo ingresar. "+error.getMessage());
                    });
                }
            }).start();
        });
    }

    private void showWorkspace() {
        final WebView page=new WebView(this);
        web=page;
        answeredChallenge=false;
        var settings=page.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setGeolocationEnabled(false);
        settings.setUserAgentString(settings.getUserAgentString()+" FieldTrackAndroid/1.15");
        String host=Uri.parse(SERVER).getHost();
        page.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri=request.getUrl();
                if ("fieldtrack".equals(uri.getScheme())) {
                    Uri current=Uri.parse(view.getUrl()==null ? "" : view.getUrl());
                    if (request.isForMainFrame() && "https".equals(current.getScheme()) && host.equals(current.getHost())) {
                        String action=uri.getHost();
                        if ("login".equals(action)) view.post(()->showLogin(true));
                        else if ("sound".equals(action)) testAlert();
                        else if ("stop".equals(action)) stopService(new Intent(MainActivity.this,RouteService.class));
                        else if ("start".equals(action) || "resume".equals(action)) {
                            try { beginRoute(Integer.parseInt(uri.getLastPathSegment())); }
                            catch (NumberFormatException ignored) { /* Malformed route. */ }
                        }
                    }
                    return true;
                }
                return !"https".equals(uri.getScheme()) || !host.equals(uri.getHost()) || uri.getPort()!=-1;
            }

            @Override public void onReceivedHttpAuthRequest(WebView view,HttpAuthHandler handler,String requestedHost,String realm) {
                if (!host.equals(requestedHost) || BuildConfig.DEMO_GATE.isEmpty() || answeredChallenge) {
                    handler.cancel();
                    if (host.equals(requestedHost)) view.post(()->{
                        showLogin(false);
                        Toast.makeText(MainActivity.this,"Reinicia el túnel de FieldTrack con la política actualizada.",Toast.LENGTH_LONG).show();
                    });
                    return;
                }
                answeredChallenge=true;
                handler.proceed(account,BuildConfig.DEMO_GATE);
            }

            @Override public void onPageFinished(WebView view,String url) {
                answeredChallenge=false;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (upload!=null) upload.onReceiveValue(null);
                upload=callback;
                try {
                    if (params.isCaptureEnabled()) {
                        capturedPhoto=CaptureFiles.create(MainActivity.this);
                        Intent camera=new Intent(android.provider.MediaStore.ACTION_IMAGE_CAPTURE);
                        camera.putExtra(android.provider.MediaStore.EXTRA_OUTPUT,capturedPhoto);
                        camera.setClipData(android.content.ClipData.newRawUri("Foto de evidencia",capturedPhoto));
                        camera.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION|Intent.FLAG_GRANT_READ_URI_PERMISSION);
                        try {
                            startActivityForResult(camera,29);
                            return true;
                        } catch (android.content.ActivityNotFoundException unavailable) {
                            getContentResolver().delete(capturedPhoto,null,null);
                            capturedPhoto=null;
                        }
                    }
                    startActivityForResult(params.createIntent(),28);
                    return true;
                } catch (RuntimeException failure) {
                    if(capturedPhoto!=null) getContentResolver().delete(capturedPhoto,null,null);
                    capturedPhoto=null;
                    upload.onReceiveValue(null);
                    upload=null;
                    return true;
                }
            }
        });
        setScreen(page);
        ensureActiveRoute();
        var manager=CookieManager.getInstance();
        manager.setCookie(SERVER,MARKER,marked->{
            if (!marked || web!=page) return;
            manager.setCookie(SERVER,api.cookie+"; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=28800",written->{
                if (written && web==page) {
                    manager.flush();
                    page.loadUrl(SERVER+"/",java.util.Collections.singletonMap("ngrok-skip-browser-warning","true"));
                }
            });
        });
    }

    private void testAlert() {
        if (Build.VERSION.SDK_INT>=33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)!=PackageManager.PERMISSION_GRANTED) {
            pendingPermission=this::testAllowedAlert;
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS},1);
        } else testAllowedAlert();
    }

    private void testAllowedAlert() {
        RouteService.configureAlerts(this);
        boolean played=RouteService.postAlert(this,"fieldtrack-test","Prueba de aviso de llegada",
                "Es el mismo canal que usa FieldTrack al entrar o salir.",System.currentTimeMillis());
        Toast.makeText(this,played ? "Notificación de prueba enviada" :
                "Comprueba las notificaciones de FieldTrack, el volumen y No molestar.",Toast.LENGTH_LONG).show();
    }

    @Override protected void onResume() {
        super.onResume();
        foreground=true;
        RouteService.recordAppState("app_foreground");
        nextRouteCheck=0;
        ensureActiveRoute();
    }

    @Override protected void onPause() {
        foreground=false;
        routeChecks.removeCallbacksAndMessages(null);
        super.onPause();
    }

    @Override protected void onStop() {
        RouteService.recordAppState("app_background");
        super.onStop();
    }

    private void ensureActiveRoute() {
        if (!foreground || api==null || web==null) return;
        long now=android.os.SystemClock.elapsedRealtime();
        if (now<nextRouteCheck) return;
        nextRouteCheck=now+10000;
        routeChecks.postDelayed(this::ensureActiveRoute,10050);
        if (starting || checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION)!=PackageManager.PERMISSION_GRANTED) return;
        FieldTrackApi connection=api;
        String user=account,secret=passwordInMemory;
        new Thread(()->{
            try {
                var shifts=connection.requestWithRenewal("/api/mobile/shifts",null,user,secret).getJSONArray("shifts");
                for (int i=0;i<shifts.length();i++) {
                    JSONObject shift=shifts.getJSONObject(i);
                    if (shift.isNull("started_at") || !shift.isNull("finished_at")) continue;
                    int id=shift.getInt("id");
                    runOnUiThread(()->{ if (foreground && api==connection && !RouteService.isTracking(id)) beginRoute(id); });
                    break;
                }
            } catch (Exception ignored) { /* Retry while FieldTrack is visible. */ }
        }).start();
    }

    private void beginRoute(int shift) {
        if (starting || shift<=0 || api==null || RouteService.isTracking(shift)) return;
        Runnable launch=()->{
            if (checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION)!=PackageManager.PERMISSION_GRANTED) {
                Toast.makeText(this,"Activa la ubicación precisa para comenzar la ruta.",Toast.LENGTH_LONG).show();
                return;
            }
            starting=true;
            FieldTrackApi connection=api;
            String user=account;
            String secret=passwordInMemory;
            new Thread(()->{
                try {
                    JSONObject route=connection.requestWithRenewal("/api/mobile/shifts/"+shift+"/start",new JSONObject(),user,secret);
                    runOnUiThread(()->{
                        Intent intent=new Intent(this,RouteService.class);
                        intent.putExtra("origin",connection.origin);
                        intent.putExtra("basic",connection.basic);
                        intent.putExtra("cookie",connection.cookie);
                        intent.putExtra("username",user);
                        intent.putExtra("password",secret);
                        intent.putExtra("shift",shift);
                        intent.putExtra("server_ms",route.optLong("server_ms",System.currentTimeMillis()));
                        startForegroundService(intent);
                        starting=false;
                        if (web!=null) web.evaluateJavascript("window.dispatchEvent(new Event('fieldtrack-route-started'))",null);
                    });
                } catch (Exception error) {
                    runOnUiThread(()->{
                        starting=false;
                        Toast.makeText(this,error.getMessage(),Toast.LENGTH_LONG).show();
                    });
                }
            }).start();
        };
        var permissions=new ArrayList<String>();
        if (checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION)!=PackageManager.PERMISSION_GRANTED) {
            permissions.add(Manifest.permission.ACCESS_FINE_LOCATION);
            permissions.add(Manifest.permission.ACCESS_COARSE_LOCATION);
        }
        if (Build.VERSION.SDK_INT>=33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)!=PackageManager.PERMISSION_GRANTED)
            permissions.add(Manifest.permission.POST_NOTIFICATIONS);
        if (permissions.isEmpty()) launch.run();
        else {
            pendingPermission=launch;
            requestPermissions(permissions.toArray(new String[0]),1);
        }
    }

    @Override public void onRequestPermissionsResult(int code,String[] permissions,int[] results) {
        super.onRequestPermissionsResult(code,permissions,results);
        if (code==1 && pendingPermission!=null) {
            Runnable launch=pendingPermission;
            pendingPermission=null;
            launch.run();
        }
    }

    @Override protected void onActivityResult(int requestCode,int resultCode,Intent data) {
        super.onActivityResult(requestCode,resultCode,data);
        if ((requestCode!=28 && requestCode!=29) || upload==null) return;
        if (requestCode==29) {
            Uri photo=capturedPhoto;
            capturedPhoto=null;
            if (resultCode!=RESULT_OK && photo!=null) getContentResolver().delete(photo,null,null);
            upload.onReceiveValue(resultCode==RESULT_OK && photo!=null ? new Uri[]{photo} : null);
        } else upload.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(resultCode,data));
        upload=null;
    }

}
