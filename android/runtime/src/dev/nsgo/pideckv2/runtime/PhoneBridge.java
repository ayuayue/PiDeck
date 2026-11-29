package dev.nsgo.pideckv2.runtime;

import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

final class PhoneBridge implements Runnable, AutoCloseable {
    static final class HttpException extends Exception {
        final int status;
        final String code;
        HttpException(int status, String code) { super(code); this.status = status; this.code = code; }
    }

    static final class PendingRequest {
        final AtomicBoolean canceled = new AtomicBoolean();
        private final Thread owner;
        private boolean finished;
        PendingRequest(Thread owner) { this.owner = owner; }
        synchronized boolean isFinished() { return finished; }
        synchronized void finish() { finished = true; }
        synchronized void cancel() {
            if (!finished) {
                canceled.set(true);
                owner.interrupt();
            }
        }
    }

    private static final int MAX_BODY_BYTES = 65536;
    private static final int MAX_INPUT_CHARS = 16000;
    private final String token;
    private final AtomicBoolean closed = new AtomicBoolean();
    private final Set<Socket> activeSockets = java.util.Collections.newSetFromMap(
            new java.util.concurrent.ConcurrentHashMap<Socket, Boolean>());
    private final ThreadPoolExecutor clients = new ThreadPoolExecutor(
            4, 4, 0L, TimeUnit.MILLISECONDS, new ArrayBlockingQueue<>(16), runnable -> {
                Thread thread = new Thread(runnable, "pideck-phone-client");
                thread.setDaemon(true);
                return thread;
            }, new ThreadPoolExecutor.AbortPolicy());
    private volatile ServerSocket server;
    private Thread thread;

    PhoneBridge(String token) { this.token = token; }

    void start() throws IOException {
        if (closed.get()) throw new IOException("Phone bridge is closed");
        server = new ServerSocket(18790, 16, InetAddress.getByName("127.0.0.1"));
        thread = new Thread(this, "pideck-phone-bridge");
        thread.setDaemon(true);
        thread.start();
    }

    @Override public void run() {
        try (ServerSocket socket = server) {
            while (!closed.get()) {
                Socket client = socket.accept();
                client.setSoTimeout(10000);
                activeSockets.add(client);
                try {
                    clients.execute(() -> handle(client));
                } catch (RejectedExecutionException e) {
                    try (Socket rejected = client;
                         BufferedOutputStream out = new BufferedOutputStream(rejected.getOutputStream())) {
                        respond(out, 503, "server_busy");
                    } catch (IOException ignored) { }
                    activeSockets.remove(client);
                }
            }
        } catch (IOException ignored) {
            // The bridge is intentionally quiet: request data and credentials are never logged.
        } finally {
            server = null;
        }
    }

    private void handle(Socket socket) {
        try (Socket client = socket;
             BufferedInputStream in = new BufferedInputStream(client.getInputStream());
             BufferedOutputStream out = new BufferedOutputStream(client.getOutputStream())) {
            try {
                processRequest(client, in, out);
            } catch (HttpException e) {
                respond(out, e.status, e.code);
            } catch (IOException e) {
                respond(out, 400, "malformed_request");
            } catch (Exception e) {
                respond(out, 500, "request_failed");
            }
        } catch (IOException ignored) {
            // A disconnected client or service shutdown closes its socket; no request content is logged.
        } finally {
            activeSockets.remove(socket);
        }
    }

    private void processRequest(Socket client, BufferedInputStream in, BufferedOutputStream out) throws Exception {
        String requestLine = readLine(in, 4096);
        String[] request = requestLine.split(" ", -1);
        if (request.length != 3 || !"HTTP/1.1".equals(request[2]))
            throw new HttpException(400, "bad_request");
        Map<String, String> headers = new HashMap<>();
        int headerBytes = requestLine.length();
        while (true) {
            String line = readLine(in, 8192);
            headerBytes += line.length();
            if (headerBytes > 16384) throw new HttpException(431, "headers_too_large");
            if (line.isEmpty()) break;
            int colon = line.indexOf(':');
            if (colon <= 0) throw new HttpException(400, "bad_header");
            String key = line.substring(0, colon).trim().toLowerCase(Locale.ROOT);
            String value = line.substring(colon + 1).trim();
            if (headers.put(key, value) != null) throw new HttpException(400, "duplicate_header");
        }
        if (headers.containsKey("origin")) throw new HttpException(403, "origin_not_allowed");
        if (headers.containsKey("sec-fetch-site")) throw new HttpException(403, "fetch_site_not_allowed");
        if (!"127.0.0.1:18790".equalsIgnoreCase(headers.get("host")))
            throw new HttpException(400, "invalid_host");
        if (!"POST".equals(request[0]) || !"/phone".equals(request[1]))
            throw new HttpException(404, "not_found");
        if (!constantTimeToken(headers.get("authorization"))) throw new HttpException(401, "unauthorized");
        if (headers.containsKey("transfer-encoding")) throw new HttpException(400, "transfer_encoding_not_allowed");
        int length;
        try { length = Integer.parseInt(headers.get("content-length")); }
        catch (Exception e) { throw new HttpException(411, "content_length_required"); }
        if (length < 0) throw new HttpException(400, "bad_content_length");
        if (length > MAX_BODY_BYTES) throw new HttpException(413, "body_too_large");
        String contentType = headers.get("content-type");
        if (contentType == null || !contentType.toLowerCase(Locale.ROOT).startsWith("application/json"))
            throw new HttpException(415, "json_required");
        byte[] body = readExactly(in, length);
        JSONObject input;
        try { input = new JSONObject(new String(body, StandardCharsets.UTF_8)); }
        catch (Exception e) { throw new HttpException(400, "invalid_json"); }
        String action = input.optString("action", "");
        if ("screen".equals(action)) {
            if (!enabled()) throw new HttpException(403, "phone_control_disabled");
            respondRaw(out, 200, RuntimeAccessibilityService.screen());
            return;
        }
        if (!("click".equals(action) || "input".equals(action) || "scroll".equals(action)
                || "back".equals(action) || "home".equals(action)))
            throw new HttpException(422, "unsupported_action");
        if (!enabled()) throw new HttpException(403, "phone_control_disabled");
        String nodeId = optionalString(input, "nodeId");
        String text = optionalString(input, "text");
        String direction = optionalString(input, "direction");
        if (nodeId != null && nodeId.length() > 96) throw new HttpException(422, "invalid_node_id");
        if ("input".equals(action) && (text == null || text.length() > MAX_INPUT_CHARS))
            throw new HttpException(422, "invalid_text");
        if ("scroll".equals(action) && !("forward".equals(direction) || "backward".equals(direction)))
            throw new HttpException(422, "invalid_direction");
        PendingRequest pending = new PendingRequest(Thread.currentThread());
        Thread disconnect = new Thread(() -> {
            while (!pending.isFinished()) {
                try {
                    in.read();
                    pending.cancel();
                    return;
                } catch (SocketTimeoutException waiting) {
                    // A quiet connection may still be awaiting the device approval.
                } catch (IOException closed) {
                    pending.cancel();
                    return;
                }
            }
        }, "pideck-phone-disconnect");
        disconnect.setDaemon(true);
        disconnect.start();
        try {
            RuntimeAccessibilityService.operate(action, nodeId, text, direction, pending.canceled);
        } finally {
            pending.finish();
        }
        respondRaw(out, 200, "{\"ok\":true}");
    }

    private static String optionalString(JSONObject object, String key) throws HttpException {
        if (!object.has(key) || object.isNull(key)) return null;
        Object value = object.opt(key);
        if (!(value instanceof String)) throw new HttpException(422, "invalid_" + key);
        return (String) value;
    }

    private boolean enabled() {
        RuntimeService service = RuntimeService.current();
        return !closed.get() && service != null && service.isPhoneControlEnabled();
    }

    private boolean constantTimeToken(String authorization) {
        if (authorization == null || !authorization.startsWith("Bearer ")) return false;
        byte[] expected = token.getBytes(StandardCharsets.UTF_8);
        byte[] actual = authorization.substring(7).getBytes(StandardCharsets.UTF_8);
        return MessageDigest.isEqual(expected, actual);
    }

    private static String readLine(BufferedInputStream in, int max) throws IOException, HttpException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        int value;
        while ((value = in.read()) != -1) {
            if (value == '\n') break;
            if (value != '\r') out.write(value);
            if (out.size() > max) throw new HttpException(431, "line_too_large");
        }
        if (value == -1 && out.size() == 0) throw new IOException("unexpected EOF");
        return out.toString("UTF-8");
    }

    private static byte[] readExactly(BufferedInputStream in, int size) throws IOException {
        byte[] bytes = new byte[size];
        int offset = 0;
        while (offset < size) {
            int count = in.read(bytes, offset, size - offset);
            if (count < 0) throw new IOException("short request body");
            offset += count;
        }
        return bytes;
    }

    private static void respond(BufferedOutputStream out, int status, String code) throws IOException {
        JSONObject body = new JSONObject();
        try { body.put("error", code); }
        catch (Exception impossible) { throw new IOException(impossible); }
        respondRaw(out, status, body.toString());
    }

    private static void respondRaw(BufferedOutputStream out, int status, String body) throws IOException {
        byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
        String label = status == 200 ? "OK" : "Error";
        out.write(("HTTP/1.1 " + status + " " + label + "\r\nContent-Type: application/json; charset=utf-8\r\n"
                + "Content-Length: " + bytes.length + "\r\nConnection: close\r\nCache-Control: no-store\r\n\r\n")
                .getBytes(StandardCharsets.US_ASCII));
        out.write(bytes);
        out.flush();
    }

    @Override public void close() {
        if (!closed.compareAndSet(false, true)) return;
        RuntimeAccessibilityService.invalidateControl();
        ServerSocket listener = server;
        if (listener != null) try { listener.close(); } catch (IOException ignored) { }
        for (Socket socket : activeSockets) {
            try { socket.close(); } catch (IOException ignored) { }
        }
        activeSockets.clear();
        clients.shutdownNow();
    }
}
