package com.pideck.mobile;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.ConnectivityManager;
import android.net.Network;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.InetAddress;
import java.net.URI;
import java.net.URISyntaxException;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.nio.charset.Charset;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ThreadFactory;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.regex.Pattern;

import okhttp3.Authenticator;
import okhttp3.Call;
import okhttp3.ConnectionPool;
import okhttp3.CookieJar;
import okhttp3.Dispatcher;
import okhttp3.Interceptor;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okhttp3.ResponseBody;

/**
 * Finite JSON transport for the paired mobile relay.
 *
 * <p>Every call is one buffered request/response pair against the single pinned relay origin, and
 * the answer comes back to JavaScript as a plain JSON string. The WebView cannot do this job on a
 * phone: its preflight stalls for up to 50 s whenever the network switches, while the same request
 * on the same interface answers in about a second natively.
 *
 * <p>The rules below are enforced here rather than in the web layer, because this plugin is the
 * only component that actually holds the bearer token and the socket:
 * <ul>
 *   <li>HTTPS origins only, and only relative {@code /api/} paths on that origin.
 *   <li>No credentials in the query string, no cookies, no redirects, no authentication
 *       challenge, no automatic retry: a POST body must never be sent twice.
 *   <li>Streaming endpoints are pinned to the poll transport.
 *   <li>Responses are bounded and returned as data, including non-2xx statuses.
 * </ul>
 */
@CapacitorPlugin(name = "RelayHttp")
public class RelayHttpPlugin extends Plugin {

    /** Fixed origin the relay authorizes; the web layer may not choose another. */
    private static final String FIXED_ORIGIN = "http://localhost";
    private static final String JSON = "application/json";
    private static final MediaType JSON_MEDIA_TYPE = MediaType.get(JSON);

    private static final Pattern AUTHORIZATION_PATTERN = Pattern.compile("^Bearer pdm_[A-Za-z0-9_-]{43}$");
    private static final Pattern REQUEST_ID_PATTERN = Pattern.compile(
            "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$");

    /** A relay reply above this size is treated as a transport failure, never as data. */
    private static final int MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
    /** Chat bodies may carry a few base64 images; bound them before they reach the socket. */
    private static final int MAX_REQUEST_CHARS = 24 * 1024 * 1024;
    private static final String ORIGIN_PREFS = "PiDeckRelayOriginPins";
    private static final int MAX_ORIGIN_PINS = 128;

    /** Long polls hold a call open, so the pool must exceed the eight poll streams per device. */
    private static final int MAX_PARALLEL_REQUESTS = RelayExecutor.MAX_PARALLEL_REQUESTS;
    private static final long CONNECT_TIMEOUT_SECONDS = 15;
    /** The relay closes an idle poll stream after 45 s; wait for it instead of timing out first. */
    private static final long READ_TIMEOUT_SECONDS = 60;
    private static final long WRITE_TIMEOUT_SECONDS = 30;

    /** Refuses the second send that OkHttp would otherwise attempt on its own. */
    private static final Interceptor SINGLE_SEND = new Interceptor() {
        @Override
        public Response intercept(Chain chain) throws IOException {
            Request request = chain.request();
            SendGuard guard = request.tag(SendGuard.class);
            if (guard == null || !guard.claimSend()) {
                throw new IOException("relay request may only be sent once");
            }
            Response response = chain.proceed(request);
            if (response.code() == 503 && response.header("Retry-After") != null) {
                // OkHttp repeats any request, POST bodies included, whenever a 503 carries
                // "Retry-After: 0". Drop the hint so the status reaches JavaScript exactly once.
                response = response.newBuilder().removeHeader("Retry-After").build();
            }
            return response;
        }
    };

    private final ConcurrentHashMap<String, RelayCall> inFlight = new ConcurrentHashMap<>();

    private final RelayExecutor executor = new RelayExecutor(new ThreadFactory() {
        private final AtomicInteger next = new AtomicInteger();

        @Override
        public Thread newThread(Runnable runnable) {
            Thread thread = new Thread(runnable, "relay-http-" + next.incrementAndGet());
            thread.setDaemon(true);
            return thread;
        }
    });

    private final OkHttpClient client = new OkHttpClient.Builder()
            .dispatcher(newDispatcher())
            .connectionPool(new ConnectionPool(MAX_PARALLEL_REQUESTS, 5, TimeUnit.MINUTES))
            .addNetworkInterceptor(SINGLE_SEND)
            .retryOnConnectionFailure(false)
            .followRedirects(false)
            .followSslRedirects(false)
            .cookieJar(CookieJar.NO_COOKIES)
            .authenticator(Authenticator.NONE)
            .proxyAuthenticator(Authenticator.NONE)
            .connectTimeout(CONNECT_TIMEOUT_SECONDS, TimeUnit.SECONDS)
            .readTimeout(READ_TIMEOUT_SECONDS, TimeUnit.SECONDS)
            .writeTimeout(WRITE_TIMEOUT_SECONDS, TimeUnit.SECONDS)
            .build();

    // An HTTP/2 socket can remain half-open for a minute after a radio change. evictAll()
    // alone leaves multiplexed connections carrying long polls eligible for new requests.
    // Give the new default network its own pool. Don't replay writes, or interrupt unrelated calls.
    private Network pooledNetwork;
    private OkHttpClient networkClient = client;

    private synchronized OkHttpClient currentClient() throws IOException {
        ConnectivityManager connectivity = getContext().getSystemService(ConnectivityManager.class);
        Network active = connectivity == null ? null : connectivity.getActiveNetwork();
        if (active == null) throw new IOException("No active network");
        if (!active.equals(pooledNetwork)) {
            networkClient.connectionPool().evictAll();
            networkClient = client.newBuilder()
                    .connectionPool(new ConnectionPool(MAX_PARALLEL_REQUESTS, 45, TimeUnit.SECONDS))
                    .build();
            pooledNetwork = active;
        }
        return networkClient;
    }

    private static Dispatcher newDispatcher() {
        Dispatcher dispatcher = new Dispatcher();
        // OkHttp allows five calls per host by default, which eight long polls would exhaust:
        // every chat message queued behind them would wait for a poll to return.
        dispatcher.setMaxRequests(MAX_PARALLEL_REQUESTS);
        dispatcher.setMaxRequestsPerHost(MAX_PARALLEL_REQUESTS);
        return dispatcher;
    }

    /**
     * Sends one finite GET or POST to the relay.
     *
     * <p>Resolves {@code {status, body, contentType, etag?}} for every HTTP status, including 401
     * and 204. Rejects with a generic code only when the request is invalid, cancelled, or the
     * transport itself failed. No message, code or log entry repeats a token, a URL or a body.
     */
    @PluginMethod
    public void request(PluginCall call) {
        final RelayRequest request;
        try {
            request = RelayRequest.parse(call);
        } catch (IllegalArgumentException invalid) {
            call.reject("Invalid relay request", "relay-http-invalid");
            return;
        }

        if (!isOriginPinned(request.authorization, request.origin)) {
            call.reject("Relay request failed", "relay-http-origin-mismatch");
            return;
        }

        RelayCall relay = new RelayCall(request, call);
        if (inFlight.putIfAbsent(request.id, relay) != null) {
            call.reject("Invalid relay request", "relay-http-invalid");
            return;
        }
        try {
            executor.execute(relay);
        } catch (RejectedExecutionException saturated) {
            inFlight.remove(request.id, relay);
            relay.fail();
            return;
        }
        relay.removeIfQueuedAfterCancel();
    }

    /** Bind each opaque device credential to its first paired origin in app-private storage. */
    private boolean isOriginPinned(String authorization, String origin) {
        final String digest;
        try {
            byte[] bytes = MessageDigest.getInstance("SHA-256").digest(authorization.getBytes(StandardCharsets.US_ASCII));
            StringBuilder hex = new StringBuilder(bytes.length * 2);
            for (byte value : bytes) hex.append(String.format(Locale.ROOT, "%02x", value & 0xff));
            digest = "token." + hex;
        } catch (NoSuchAlgorithmException unavailable) {
            return false;
        }
        SharedPreferences prefs = getContext().getSharedPreferences(ORIGIN_PREFS, Context.MODE_PRIVATE);
        synchronized (prefs) {
            String pinned = prefs.getString(digest, null);
            if (pinned != null) return pinned.equals(origin);
            if (prefs.getAll().size() >= MAX_ORIGIN_PINS) return false;
            return prefs.edit().putString(digest, origin).commit();
        }
    }

    /** Aborts an in-flight call by id. Unknown ids are ignored so late aborts stay harmless. */
    @PluginMethod
    public void cancel(PluginCall call) {
        String id = call.getString("id");
        if (id != null) {
            RelayCall relay = inFlight.get(id);
            if (relay != null) {
                relay.cancel();
            }
        }
        call.resolve();
    }

    @Override
    protected void handleOnDestroy() {
        for (RelayCall relay : inFlight.values()) {
            relay.abort();
        }
        inFlight.clear();
        client.dispatcher().cancelAll();
        synchronized (this) {
            networkClient.connectionPool().evictAll();
        }
        executor.shutdownNow();
    }

    private static String readBody(ResponseBody body) throws IOException {
        if (body == null) {
            return "";
        }
        long declared = body.contentLength();
        if (declared > MAX_RESPONSE_BYTES) {
            throw new IOException("relay response too large");
        }
        MediaType mediaType = body.contentType();
        Charset charset = mediaType == null ? StandardCharsets.UTF_8 : mediaType.charset(StandardCharsets.UTF_8);
        ByteArrayOutputStream buffer = new ByteArrayOutputStream(declared > 0 ? (int) declared : 8192);
        InputStream input = body.byteStream();
        byte[] chunk = new byte[8192];
        int total = 0;
        int read;
        while ((read = input.read(chunk)) != -1) {
            total += read;
            if (total > MAX_RESPONSE_BYTES) {
                throw new IOException("relay response too large");
            }
            buffer.write(chunk, 0, read);
        }
        return new String(buffer.toByteArray(), charset);
    }

    /** Parsed and validated form of one {@code request()} payload. */
    private static final class RelayRequest {

        final String id;
        final String origin;
        final String url;
        final boolean post;
        final String authorization;
        final String body;

        private RelayRequest(String id, String origin, String url, boolean post, String authorization, String body) {
            this.id = id;
            this.origin = origin;
            this.url = url;
            this.post = post;
            this.authorization = authorization;
            this.body = body;
        }

        static RelayRequest parse(PluginCall call) {
            String id = call.getString("id");
            if (id == null || !REQUEST_ID_PATTERN.matcher(id).matches()) {
                throw new IllegalArgumentException("id");
            }

            String baseUrl = parseOrigin(call.getString("origin"));

            String method = call.getString("method");
            boolean post;
            if ("GET".equals(method)) {
                post = false;
            } else if ("POST".equals(method)) {
                post = true;
            } else {
                throw new IllegalArgumentException("method");
            }

            String authorization = call.getString("authorization");
            if (authorization == null || !AUTHORIZATION_PATTERN.matcher(authorization).matches()) {
                throw new IllegalArgumentException("authorization");
            }

            String body = call.getString("body");
            if (body != null && (!post || body.length() > MAX_REQUEST_CHARS)) {
                throw new IllegalArgumentException("body");
            }

            return new RelayRequest(id, baseUrl, baseUrl + parsePath(call.getString("path")), post, authorization, body);
        }
    }

    /** Returns the canonical {@code https://host[:port]} base for a strict origin. */
    private static String parseOrigin(String origin) {
        if (origin == null || origin.isEmpty()) {
            throw new IllegalArgumentException("origin");
        }
        final URI uri;
        try {
            uri = new URI(origin);
        } catch (URISyntaxException malformed) {
            throw new IllegalArgumentException("origin");
        }
        if (!"https".equals(uri.getScheme()) || !uri.isAbsolute() || uri.isOpaque()) {
            throw new IllegalArgumentException("origin");
        }
        if (uri.getRawUserInfo() != null || uri.getRawQuery() != null || uri.getRawFragment() != null) {
            throw new IllegalArgumentException("origin");
        }
        String rawPath = uri.getRawPath();
        if (rawPath != null && !rawPath.isEmpty() && !"/".equals(rawPath)) {
            throw new IllegalArgumentException("origin");
        }
        String host = uri.getHost();
        if (host == null || host.isEmpty() || uri.getRawAuthority() == null) {
            throw new IllegalArgumentException("origin");
        }
        int port = uri.getPort();
        if (port == -1) {
            port = 443;
        }
        if (port < 1 || port > 65535) {
            throw new IllegalArgumentException("origin");
        }
        rejectLoopbackHost(host);
        // Drop a redundant :443 so one server always maps to one base URL.
        return port == 443 ? "https://" + host : "https://" + host + ":" + port;
    }

    /**
     * Rejects loopback targets by syntax only: resolving a DNS name here would block the main
     * thread, and the relay itself already refuses to pair a loopback address.
     */
    private static void rejectLoopbackHost(String host) {
        String bare = host;
        if (bare.startsWith("[") && bare.endsWith("]")) {
            bare = bare.substring(1, bare.length() - 1);
        }
        String lower = bare.toLowerCase(Locale.ROOT);
        if (lower.equals("localhost") || lower.endsWith(".localhost")) {
            throw new IllegalArgumentException("origin");
        }
        if (!looksLikeIpLiteral(lower)) {
            return;
        }
        final InetAddress address;
        try {
            address = InetAddress.getByName(bare);
        } catch (IOException notAnAddress) {
            throw new IllegalArgumentException("origin");
        }
        if (address.isLoopbackAddress() || address.isAnyLocalAddress()) {
            throw new IllegalArgumentException("origin");
        }
    }

    private static boolean looksLikeIpLiteral(String host) {
        if (host.indexOf(':') >= 0) {
            return true;
        }
        int dots = 0;
        for (int i = 0; i < host.length(); i++) {
            char c = host.charAt(i);
            if (c == '.') {
                dots++;
            } else if (c < '0' || c > '9') {
                return false;
            }
        }
        return dots == 3;
    }

    /**
     * Validates an absolute relay path and returns it with the poll transport pinned.
     *
     * <p>Accepts only {@code /api/...} on the parsed origin: no scheme, authority or userinfo, no
     * fragment, no empty or dot segments, no encoded separators, no control characters, and no
     * query parameter whose name mentions a token.
     */
    private static String parsePath(String path) {
        if (path == null || path.isEmpty()) {
            throw new IllegalArgumentException("path");
        }
        final URI uri;
        try {
            uri = new URI(path);
        } catch (URISyntaxException malformed) {
            throw new IllegalArgumentException("path");
        }
        if (uri.isAbsolute() || uri.getScheme() != null || uri.getRawAuthority() != null || uri.getRawUserInfo() != null) {
            throw new IllegalArgumentException("path");
        }
        if (uri.getRawFragment() != null) {
            throw new IllegalArgumentException("path");
        }
        String rawPath = uri.getRawPath();
        if (rawPath == null || !rawPath.startsWith("/api/") || rawPath.endsWith("/") || rawPath.contains("//")) {
            throw new IllegalArgumentException("path");
        }
        checkSegments(rawPath);
        String lowerPath = rawPath.toLowerCase(Locale.ROOT);
        if (lowerPath.equals("/api/pair") || lowerPath.startsWith("/api/pair/")) {
            throw new IllegalArgumentException("path");
        }

        String rawQuery = uri.getRawQuery();
        if (rawQuery != null && !rawQuery.isEmpty()) {
            checkQuery(rawQuery);
        }
        // /api/chat, /api/events and */stream are long-lived on the relay; only the poll transport
        // keeps them finite, so pin it here instead of trusting the caller.
        if (lowerPath.equals("/api/chat") || lowerPath.equals("/api/events") || lowerPath.endsWith("/stream")) {
            rawQuery = forcePoll(rawQuery);
        }
        return rawQuery == null || rawQuery.isEmpty() ? rawPath : rawPath + "?" + rawQuery;
    }

    private static void checkSegments(String rawPath) {
        int start = 1;
        while (start <= rawPath.length()) {
            int end = rawPath.indexOf('/', start);
            if (end < 0) {
                end = rawPath.length();
            }
            String segment = percentDecode(rawPath.substring(start, end));
            if (segment == null || segment.isEmpty() || segment.equals(".") || segment.equals("..") ||
                    segment.indexOf('/') >= 0 || segment.indexOf('\\') >= 0 || hasControlCharacter(segment)) {
                throw new IllegalArgumentException("path");
            }
            if (end == rawPath.length()) {
                return;
            }
            start = end + 1;
        }
    }

    private static void checkQuery(String rawQuery) {
        int start = 0;
        while (start <= rawQuery.length()) {
            int end = rawQuery.indexOf('&', start);
            if (end < 0) {
                end = rawQuery.length();
            }
            String parameter = rawQuery.substring(start, end);
            int equals = parameter.indexOf('=');
            String name = percentDecode((equals < 0 ? parameter : parameter.substring(0, equals)).replace('+', ' '));
            if (name == null || hasControlCharacter(name) || name.toLowerCase(Locale.ROOT).contains("token")) {
                throw new IllegalArgumentException("path");
            }
            if (equals >= 0) {
                String value = percentDecode(parameter.substring(equals + 1).replace('+', ' '));
                if (value == null || hasControlCharacter(value)) {
                    throw new IllegalArgumentException("path");
                }
            }
            if (end == rawQuery.length()) {
                return;
            }
            start = end + 1;
        }
    }

    /** Keeps every other parameter but replaces any {@code transport} value with {@code poll}. */
    private static String forcePoll(String rawQuery) {
        StringBuilder kept = new StringBuilder();
        if (rawQuery != null) {
            for (String parameter : rawQuery.split("&")) {
                if (parameter.isEmpty()) {
                    continue;
                }
                int equals = parameter.indexOf('=');
                String name = percentDecode((equals < 0 ? parameter : parameter.substring(0, equals)).replace('+', ' '));
                if (name == null) {
                    throw new IllegalArgumentException("path");
                }
                if (name.equalsIgnoreCase("transport")) {
                    continue;
                }
                if (kept.length() > 0) {
                    kept.append('&');
                }
                kept.append(parameter);
            }
        }
        if (kept.length() > 0) {
            kept.append('&');
        }
        return kept.append("transport=poll").toString();
    }

    /** Percent-decodes one path or query component, or returns null when it is malformed. */
    private static String percentDecode(String value) {
        int percent = value.indexOf('%');
        if (percent < 0) {
            return value;
        }
        ByteArrayOutputStream bytes = new ByteArrayOutputStream(value.length());
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            if (c == '%') {
                if (i + 2 >= value.length()) {
                    return null;
                }
                int high = Character.digit(value.charAt(i + 1), 16);
                int low = Character.digit(value.charAt(i + 2), 16);
                if (high < 0 || low < 0) {
                    return null;
                }
                bytes.write((high << 4) | low);
                i += 2;
            } else {
                byte[] encoded = String.valueOf(c).getBytes(StandardCharsets.UTF_8);
                bytes.write(encoded, 0, encoded.length);
            }
        }
        return new String(bytes.toByteArray(), StandardCharsets.UTF_8);
    }

    private static boolean hasControlCharacter(String value) {
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            if (c < 0x20 || c == 0x7f) {
                return true;
            }
        }
        return false;
    }

    /** Counts send attempts so a call can never put its body on the wire twice. */
    private static final class SendGuard {

        private final AtomicInteger attempts = new AtomicInteger();

        boolean claimSend() {
            return attempts.incrementAndGet() == 1;
        }
    }

    /** One in-flight call, from the JavaScript promise to the cancelled socket. */
    private final class RelayCall implements Runnable {

        private final RelayRequest request;
        private final PluginCall pluginCall;
        private final SendGuard guard = new SendGuard();
        private final AtomicBoolean settled = new AtomicBoolean();
        private final Object lock = new Object();

        private Call call;
        private boolean aborted;

        RelayCall(RelayRequest request, PluginCall pluginCall) {
            this.request = request;
            this.pluginCall = pluginCall;
        }

        @Override
        public void run() {
            try {
                synchronized (lock) {
                    if (aborted) {
                        return;
                    }
                }
                Call httpCall = currentClient().newCall(buildRequest());
                synchronized (lock) {
                    if (aborted) {
                        return;
                    }
                    call = httpCall;
                }
                try (Response response = httpCall.execute()) {
                    String etag = response.header("ETag");
                    String contentType = response.header("Content-Type");
                    JSObject result = new JSObject();
                    result.put("status", response.code());
                    result.put("body", readBody(response.body()));
                    result.put("contentType", contentType == null ? "" : contentType);
                    if (etag != null) {
                        result.put("etag", etag);
                    }
                    if (settled.compareAndSet(false, true)) {
                        pluginCall.resolve(result);
                    }
                }
            } catch (IOException | RuntimeException failure) {
                // Never pass the exception on: its message can embed a URL, a header or a body.
                fail();
            } finally {
                inFlight.remove(request.id, this);
            }
        }

        private Request buildRequest() {
            Request.Builder builder = new Request.Builder()
                    .url(request.url)
                    .tag(SendGuard.class, guard)
                    .header("Origin", FIXED_ORIGIN)
                    .header("Accept", JSON)
                    .header("Authorization", request.authorization)
                    .header("Cache-Control", "no-store");
            if (!request.post) {
                return builder.get().build();
            }
            String body = request.body == null ? "" : request.body;
            return builder.post(RequestBody.create(body, JSON_MEDIA_TYPE)).build();
        }

        /** Aborts the socket or queued task and settles the promise as cancelled. */
        void cancel() {
            // Claim cancellation before closing the socket: the awakened worker may fail()
            // immediately, and must not replace this cancellation with a transport error.
            boolean cancelled = settled.compareAndSet(false, true);
            abort();
            boolean wasQueued = executor.removeQueued(this);
            if (wasQueued) {
                // A queued task will never enter run(), so its finally block cannot clean the map.
                inFlight.remove(request.id, this);
            }
            if (cancelled) {
                pluginCall.reject("Relay request cancelled", "relay-http-cancelled");
            }
        }

        /**
         * Cleans up a cancel that raced with submission: remove the just-queued task and its map
         * entry. Running tasks return false and are released by run()'s finally block.
         */
        void removeIfQueuedAfterCancel() {
            synchronized (lock) {
                if (!aborted) {
                    return;
                }
            }
            if (executor.removeQueued(this)) {
                inFlight.remove(request.id, this);
            }
        }

        /** Settles the promise with the generic sanitized transport failure. */
        void fail() {
            if (settled.compareAndSet(false, true)) {
                pluginCall.reject("Relay request failed", "relay-http-failed");
            }
        }

        /** Aborts the socket without touching the bridge, which is already going away. */
        void abort() {
            synchronized (lock) {
                aborted = true;
                if (call != null) {
                    call.cancel();
                }
            }
        }
    }
}
