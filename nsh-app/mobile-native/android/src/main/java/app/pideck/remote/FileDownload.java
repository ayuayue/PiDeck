package app.pideck.remote;

import android.net.Uri;
import android.util.JsonReader;
import android.util.JsonToken;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.CookieHandler;
import java.net.HttpURLConnection;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import java.util.Set;

/** A page can name a project file, never a server, credential, destination or response type. */
final class FileDownload {
    static final int LIMIT = 8 * 1024 * 1024;
    static final int MAX_RESPONSE = ((LIMIT + 2) / 3) * 4 + 4096;
    private static final String PREFIX = "pideck-download://save?projectId=";
    private final String projectId, path;
    final String name;

    private FileDownload(String projectId, String path) {
        this.projectId = projectId;
        this.path = path;
        name = path.substring(path.lastIndexOf('/') + 1);
    }

    static FileDownload parse(String url) {
        if (url == null || url.length() > 16384 || !url.startsWith(PREFIX)) return null;
        int split = url.indexOf("&path=", PREFIX.length());
        if (split < 0) return null;
        String project = Uri.decode(url.substring(PREFIX.length(), split));
        String path = Uri.decode(url.substring(split + 6));
        if (!url.equals(PREFIX + Uri.encode(project) + "&path=" + Uri.encode(path)) || !valid(project) || !valid(path)
                || path.contains(":") || path.contains("\\")) return null;
        for (String part : path.split("/", -1)) {
            if (part.isEmpty() || part.equals(".") || part.equals("..") || part.equalsIgnoreCase(".git")) return null;
        }
        FileDownload file = new FileDownload(project, path);
        return valid(file.name) && file.name.getBytes(StandardCharsets.UTF_8).length <= 255 ? file : null;
    }

    private static boolean valid(String text) {
        return !text.isEmpty() && text.equals(text.trim()) && text.codePoints().noneMatch(c ->
                Character.isISOControl(c) || Character.getType(c) == Character.FORMAT || c == 0x2028 || c == 0x2029);
    }

    static String cookie(Endpoint endpoint, String header) {
        if (header == null) return null;
        String prefix = endpoint.lan ? "pideck-lan=" : "__Host-pideck=";
        String found = null;
        for (String pair : header.split(";")) {
            pair = pair.trim();
            if (!pair.startsWith(prefix)) continue;
            if (found != null || !pair.substring(prefix.length()).matches("[A-Za-z0-9_-]{43}")) return null;
            found = pair;
        }
        return found;
    }

    static final class Rejected extends IOException {
        final int status;
        Rejected(int status) { this.status = status; }
    }

    byte[] fetch(HttpURLConnection connection, Endpoint endpoint, String login) throws IOException {
        String url = endpoint.origin + "/api/download";
        if (!connection.getURL().toString().equals(url) || CookieHandler.getDefault() != null
                || login == null || !login.equals(cookie(endpoint, login))) throw new Rejected(401);
        byte[] body;
        try {
            body = new JSONObject().put("projectId", projectId).put("path", path).toString().getBytes(StandardCharsets.UTF_8);
        } catch (JSONException e) { throw new IOException(e); }
        connection.setInstanceFollowRedirects(false);
        connection.setConnectTimeout(8000);
        connection.setReadTimeout(15000);
        connection.setUseCaches(false);
        connection.setRequestMethod("POST");
        connection.setDoOutput(true);
        connection.setFixedLengthStreamingMode(body.length);
        connection.setRequestProperty("Content-Type", "application/json");
        connection.setRequestProperty("Origin", endpoint.origin);
        connection.setRequestProperty("Cookie", login);
        if (Thread.currentThread().isInterrupted()) throw new IOException();
        try (var out = connection.getOutputStream()) { out.write(body); }
        int status = connection.getResponseCode();
        if (status != 200) throw new Rejected(status);
        String type = connection.getContentType();
        if (!url.equals(connection.getURL().toString()) || type == null || !type.split(";", 2)[0].trim().equalsIgnoreCase("application/json")) throw new IOException();
        if (connection.getContentLengthLong() > MAX_RESPONSE) throw new Rejected(413);
        try (InputStream stream = connection.getInputStream()) { return read(stream); }
    }

    byte[] read(InputStream stream) throws IOException {
        // Bound the decompressed stream even when Content-Length is absent or misleading.
        var bounded = new java.io.FilterInputStream(stream) {
            private int left = MAX_RESPONSE;
            @Override public int read(byte[] buffer, int offset, int length) throws IOException {
                if (Thread.currentThread().isInterrupted()) throw new IOException();
                int count = super.read(buffer, offset, Math.min(length, left + 1));
                if (count > left) throw new Rejected(413);
                if (count > 0) left -= count;
                return count;
            }
        };
        try (var reader = new JsonReader(new InputStreamReader(bounded, StandardCharsets.UTF_8.newDecoder()))) {
            String data = null, filename = null, mime = null;
            reader.beginObject();
            while (reader.hasNext()) {
                String key = reader.nextName();
                if (reader.peek() != JsonToken.STRING) throw new IOException();
                if (key.equals("name") && filename == null) filename = reader.nextString();
                else if (key.equals("mime") && mime == null) mime = reader.nextString();
                else if (key.equals("data") && data == null) data = reader.nextString();
                else throw new IOException();
            }
            reader.endObject();
            if (reader.peek() != JsonToken.END_DOCUMENT || !name.equals(filename) || data == null || mime == null
                    || !Set.of("application/octet-stream", "image/png", "image/jpeg", "image/webp", "image/gif").contains(mime)
                    || data.length() % 4 != 0) throw new IOException();
            int padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
            if (data.length() / 4 * 3 - padding > LIMIT) throw new Rejected(413);
            byte[] bytes = Base64.getDecoder().decode(data);
            if (bytes.length > LIMIT) throw new Rejected(413);
            return bytes;
        } catch (IllegalArgumentException | IllegalStateException e) { throw new IOException(e); }
    }
}
