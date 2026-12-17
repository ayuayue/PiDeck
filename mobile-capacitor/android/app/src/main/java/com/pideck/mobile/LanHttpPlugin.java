package com.pideck.mobile;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.InetAddress;
import java.nio.charset.Charset;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.TimeUnit;
import java.util.regex.Pattern;

import okhttp3.Call;
import okhttp3.Callback;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okhttp3.ResponseBody;

/**
 * One cleartext call to a private IPv4 address. The long-lived device token never reaches this plugin.
 */
@CapacitorPlugin(name = "LanHttp")
public class LanHttpPlugin extends Plugin {
    private static final Pattern TICKET = Pattern.compile("^Bearer pdt_[A-Za-z0-9_-]{43}$");
    private static final int MAX_RESPONSE_BYTES = 1024 * 1024;
    private static final int MAX_REQUEST_CHARS = 1024 * 1024;
    private final OkHttpClient client = new OkHttpClient.Builder()
            .connectTimeout(2, TimeUnit.SECONDS)
            .readTimeout(8, TimeUnit.SECONDS)
            .writeTimeout(8, TimeUnit.SECONDS)
            .callTimeout(8, TimeUnit.SECONDS)
            .followRedirects(false)
            .followSslRedirects(false)
            .retryOnConnectionFailure(false)
            .build();

    @PluginMethod
    public void request(PluginCall call) {
        String raw = call.getString("url");
        String method = call.getString("method", "GET");
        String authorization = call.getString("authorization");
        String body = call.getString("body");
        if (raw == null || authorization == null || !TICKET.matcher(authorization).matches() || !isPrivateApi(raw)) {
            call.reject("Invalid LAN request", "lan-http-invalid");
            return;
        }
        if (!"GET".equals(method) && !"HEAD".equals(method) && !"POST".equals(method)) {
            call.reject("Invalid LAN request", "lan-http-invalid");
            return;
        }
        if (body != null && (!"POST".equals(method) || body.length() > MAX_REQUEST_CHARS)) {
            call.reject("Invalid LAN request", "lan-http-invalid");
            return;
        }
        Request.Builder builder = new Request.Builder().url(raw).header("Authorization", authorization).header("Accept", "application/json");
        if ("POST".equals(method)) builder.post(RequestBody.create(body == null ? "" : body, MediaType.get("application/json")));
        else if ("HEAD".equals(method)) builder.head();
        else builder.get();
        client.newCall(builder.build()).enqueue(new Callback() {
            @Override
            public void onFailure(Call httpCall, IOException failed) {
                call.reject("LAN request failed", "lan-http-failed");
            }

            @Override
            public void onResponse(Call httpCall, Response response) {
                try (Response open = response) {
                    JSObject result = new JSObject();
                    result.put("status", open.code());
                    result.put("contentType", open.header("Content-Type", ""));
                    result.put("body", readBody(open.body()));
                    call.resolve(result);
                } catch (IOException failed) {
                    call.reject("LAN request failed", "lan-http-failed");
                }
            }
        });
    }

    private static boolean isPrivateApi(String raw) {
        try {
            java.net.URI uri = new java.net.URI(raw);
            if (!"http".equalsIgnoreCase(uri.getScheme()) || uri.getUserInfo() != null || uri.getFragment() != null) return false;
            String host = uri.getHost();
            int port = uri.getPort();
            String path = uri.getPath();
            String query = uri.getQuery();
            if (host == null || port < 1 || port > 65535 || path == null || !path.startsWith("/api/") || path.contains("..") || path.contains("//")) return false;
            if (query != null && (query.contains("token=") || query.contains("token%3d") || query.contains("token%3D"))) return false;
            if (!isPrivateIpv4(host) || !host.equals(InetAddress.getByName(host).getHostAddress())) return false;
            return true;
        } catch (Exception invalid) {
            return false;
        }
    }

    private static boolean isPrivateIpv4(String host) {
        String[] parts = host.split("\\.");
        if (parts.length != 4) return false;
        int[] numbers = new int[4];
        for (int index = 0; index < 4; index++) {
            if (!parts[index].matches("0|[1-9]\\d{0,2}")) return false;
            numbers[index] = Integer.parseInt(parts[index]);
            if (numbers[index] > 255) return false;
        }
        return numbers[0] == 10 || (numbers[0] == 172 && numbers[1] >= 16 && numbers[1] <= 31) || (numbers[0] == 192 && numbers[1] == 168);
    }

    private static String readBody(ResponseBody body) throws IOException {
        if (body == null) return "";
        Charset charset = body.contentType() == null ? StandardCharsets.UTF_8 : body.contentType().charset(StandardCharsets.UTF_8);
        ByteArrayOutputStream buffer = new ByteArrayOutputStream();
        InputStream input = body.byteStream();
        byte[] chunk = new byte[8192];
        int total = 0;
        int read;
        while ((read = input.read(chunk)) != -1) {
            total += read;
            if (total > MAX_RESPONSE_BYTES) throw new IOException("lan response too large");
            buffer.write(chunk, 0, read);
        }
        return buffer.toString(charset);
    }
}
