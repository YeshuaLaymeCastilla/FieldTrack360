package org.fieldtrack.mobile;

import android.util.Base64;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import javax.net.ssl.HttpsURLConnection;
import org.json.JSONObject;

final class FieldTrackApi {
    final String origin;
    final String basic;
    String cookie;

    FieldTrackApi(String origin, String basicUser, String basicPassword) throws Exception {
        URL url = new URL(origin);
        if (!"https".equals(url.getProtocol()) || url.getHost().isEmpty() || url.getUserInfo() != null
                || url.getQuery() != null || url.getRef() != null
                || !(url.getPath().isEmpty() || "/".equals(url.getPath()))) {
            throw new IOException("Escribe la URL HTTPS de FieldTrack sin rutas adicionales.");
        }
        this.origin = "https://" + url.getAuthority();
        basic = basicUser.isEmpty() ? "" : "Basic " + Base64.encodeToString(
                (basicUser + ":" + basicPassword).getBytes(StandardCharsets.UTF_8), Base64.NO_WRAP);
    }

    private FieldTrackApi(String origin, String basic) {
        this.origin = origin;
        this.basic = basic;
    }

    static FieldTrackApi authenticated(String origin, String basic, String cookie) {
        FieldTrackApi api = new FieldTrackApi(origin, basic);
        api.cookie = cookie;
        return api;
    }

    JSONObject login(String username, String password) throws Exception {
        JSONObject profile = request("/api/mobile/login",
                new JSONObject().put("username",username).put("password",password));
        if (cookie == null) throw new IOException("FieldTrack no devolvió una sesión.");
        return profile;
    }

    JSONObject requestWithRenewal(String path, JSONObject body, String username, String password) throws Exception {
        try {
            return request(path,body);
        } catch (HttpFailure failure) {
            if (failure.status != 401 || failure.tunnelAuth || username == null || password == null) throw failure;
            cookie = null;
            login(username,password);
            return request(path,body);
        }
    }

    JSONObject request(String path, JSONObject body) throws Exception {
        HttpsURLConnection http = (HttpsURLConnection) new URL(origin + path).openConnection();
        http.setInstanceFollowRedirects(false);
        http.setConnectTimeout(5000);
        http.setReadTimeout(5000);
        http.setRequestProperty("ngrok-skip-browser-warning", "true");
        if (!basic.isEmpty()) http.setRequestProperty("Authorization", basic);
        if (cookie != null) http.setRequestProperty("Cookie", cookie);
        try {
            if (body != null) {
                http.setRequestMethod("POST");
                http.setDoOutput(true);
                http.setRequestProperty("Content-Type", "application/json");
                try (var output = http.getOutputStream()) {
                    output.write(body.toString().getBytes(StandardCharsets.UTF_8));
                }
            }
            int code = http.getResponseCode();
            if (code < 200 || code >= 300) {
                String detail=null;
                try (var input=http.getErrorStream(); var result=new ByteArrayOutputStream()) {
                    if (input!=null) {
                        byte[] buffer=new byte[1024];
                        int count;
                        while (result.size()<8192 && (count=input.read(buffer))!=-1) result.write(buffer,0,count);
                        detail=new JSONObject(new String(result.toByteArray(),StandardCharsets.UTF_8)).optString("detail",null);
                    }
                } catch (Exception ignored) { /* Use the status when no JSON detail is available. */ }
                throw new HttpFailure(code,http.getHeaderField("WWW-Authenticate")!=null,detail);
            }
            for (var header : http.getHeaderFields().entrySet()) {
                if (!"Set-Cookie".equalsIgnoreCase(header.getKey())) continue;
                for (String value : header.getValue()) {
                    String pair = value.split(";",2)[0].trim();
                    if (pair.startsWith("fieldtrack_session=")) cookie = pair;
                }
            }
            try (var input = http.getInputStream(); var result = new ByteArrayOutputStream()) {
                byte[] bytes = new byte[4096];
                int count;
                while ((count = input.read(bytes)) != -1) result.write(bytes, 0, count);
                return new JSONObject(new String(result.toByteArray(), StandardCharsets.UTF_8));
            }
        } finally {
            http.disconnect();
        }
    }

    static final class HttpFailure extends IOException {
        final int status;
        final boolean tunnelAuth;
        HttpFailure(int status, boolean challenge, String detail) {
            super(status == 401 ? (challenge ? "El enlace de ngrok rechazó el acceso." :
                    "Sesión o credenciales de FieldTrack no válidas.") : detail!=null ? detail : "El servidor respondió " + status);
            this.status = status;
            this.tunnelAuth = status == 401 && challenge;
        }
    }
}

