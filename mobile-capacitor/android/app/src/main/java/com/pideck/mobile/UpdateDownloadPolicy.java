package com.pideck.mobile;

import java.io.IOException;
import java.net.HttpURLConnection;
import java.net.MalformedURLException;
import java.net.URL;
import java.util.Arrays;
import java.util.Collections;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;

/**
 * Which hosts the Android self-updater may talk to.
 *
 * The update URL arrives from the WebView, and the release manifest's asset URL is another
 * WebView-supplied string, so neither may name the host. GitHub serves a release download by
 * redirecting github.com to its own asset hosts; this policy pins exactly that chain and
 * re-checks every hop before a connection is opened. Hosts are compared literally - no
 * suffix, wildcard, subdomain or port leniency - so look-alikes such as
 * github.com.evil.test (or a downgrade to http://) are refused instead of being resolved.
 *
 * A self-hosted feed is supported the only safe way: the extra hosts are compiled into the
 * APK at build time (app/build.gradle -> {@code BuildConfig.UPDATE_FEED_HOSTS}) and merged
 * here. A WebView argument can never widen the list.
 *
 * Pure Java (no Android imports) so the rules can be unit tested on a plain JVM.
 */
public final class UpdateDownloadPolicy {

    /** Hosts every build trusts: the GitHub release download chain of the default feed. */
    public static final List<String> DEFAULT_ALLOWED_HOSTS = Collections.unmodifiableList(Arrays.asList(
        "github.com",
        "release-assets.githubusercontent.com",
        "objects.githubusercontent.com",
        "github-releases.githubusercontent.com",
        "atomgit.com",
        "gitcode.com",
        "file.atomgit.com",
        "file.gitcode.com"
    ));

    private static final int HTTPS_PORT = 443;
    private static final int MAX_REDIRECTS = 4;
    private static final int CONNECT_TIMEOUT_MS = 15_000;
    private static final int READ_TIMEOUT_MS = 30_000;

    private UpdateDownloadPolicy() {}

    /** Opens one connection for a URL this policy has already vetted. */
    public interface ConnectionFactory {
        HttpURLConnection open(URL url) throws IOException;
    }

    /** Production factory: the platform's own HttpURLConnection, with no wrapper around it. */
    public static final ConnectionFactory DEFAULT_CONNECTION_FACTORY = new ConnectionFactory() {
        @Override
        public HttpURLConnection open(URL url) throws IOException {
            return (HttpURLConnection) url.openConnection();
        }
    };

    /** A URL the updater must not open. The message is safe to show in the download error. */
    public static final class Rejected extends Exception {
        Rejected(String message) {
            super(message);
        }
    }

    /**
     * Check one URL that is about to be opened: HTTPS on the default port, no embedded
     * credentials, and a host that matches an allowed entry exactly.
     */
    public static void validateHop(URL url, Set<String> allowedHosts) throws Rejected {
        if (url == null) {
            throw new Rejected("Update URL is missing");
        }
        checkTransport(url, "Update URL");
        String host = url.getHost();
        if (host == null || host.isEmpty()) {
            throw new Rejected("Update URL has no host");
        }
        if (allowedHosts == null || !allowedHosts.contains(host.toLowerCase(Locale.ROOT))) {
            throw new Rejected("Untrusted update host: " + host);
        }
    }

    /**
     * Resolve a redirect target against the URL that produced it. Refuses a missing
     * Location, a malformed target, and any target that leaves HTTPS, smuggles credentials
     * or moves off port 443. The host allow-list is applied by {@link #validateHop} on the
     * next iteration, right before that hop is opened.
     */
    public static URL resolveRedirect(URL current, String location) throws Rejected {
        if (current == null) {
            throw new Rejected("Update URL is missing");
        }
        if (location == null || location.trim().isEmpty()) {
            throw new Rejected("Update redirect has no location");
        }
        URL next;
        try {
            next = new URL(current, location.trim());
        } catch (MalformedURLException | IllegalArgumentException error) {
            throw new Rejected("Update redirect is not a valid URL");
        }
        checkTransport(next, "Update redirect");
        if (next.getHost() == null || next.getHost().isEmpty()) {
            throw new Rejected("Update redirect has no host");
        }
        return next;
    }

    // -------------------------------------------------------------- the follower

    /**
     * Open the update URL, following at most {@link #MAX_REDIRECTS} redirects by hand.
     *
     * A GitHub release download leaves github.com for an asset host, and the runtime's
     * automatic follower would connect wherever it is pointed. Here every hop is checked
     * against the allow-list immediately before its connection is opened, automatic
     * redirects stay off, and each hop is disconnected as soon as it is no longer needed.
     * The allow-list is checked before opening, so a rejected hop never reaches the network.
     * Integrity still rests on the pinned digest plus the package/signature check after the
     * download.
     *
     * @return the open connection for the final 2xx response; the caller must disconnect it
     */
    public static HttpURLConnection openFollowingRedirects(String raw, Set<String> allowedHosts)
        throws IOException, Rejected {
        return openFollowingRedirects(raw, allowedHosts, DEFAULT_CONNECTION_FACTORY);
    }

    /** Same follower, with the connection creation injected so it can be tested off-device. */
    public static HttpURLConnection openFollowingRedirects(
        String raw,
        Set<String> allowedHosts,
        ConnectionFactory factory
    ) throws IOException, Rejected {
        if (factory == null) {
            throw new Rejected("Update connection factory is missing");
        }
        URL current;
        try {
            current = new URL(raw);
        } catch (MalformedURLException error) {
            throw new Rejected("Invalid update URL");
        }
        for (int hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
            validateHop(current, allowedHosts);
            HttpURLConnection connection = factory.open(current);
            if (connection == null) {
                throw new Rejected("Update connection could not be opened");
            }
            connection.setConnectTimeout(CONNECT_TIMEOUT_MS);
            connection.setReadTimeout(READ_TIMEOUT_MS);
            connection.setInstanceFollowRedirects(false);
            connection.setRequestProperty("Accept", "application/octet-stream");
            connection.setRequestProperty("Cache-Control", "no-store");

            int status;
            try {
                status = connection.getResponseCode();
            } catch (IOException error) {
                connection.disconnect();
                throw error;
            }
            if (isRedirect(status)) {
                String location = connection.getHeaderField("Location");
                connection.disconnect();
                current = resolveRedirect(current, location);
                continue;
            }
            if (status < 200 || status >= 300) {
                connection.disconnect();
                throw new IOException("HTTP " + status);
            }
            return connection;
        }
        throw new Rejected("Too many update redirects");
    }

    private static boolean isRedirect(int status) {
        return status == HttpURLConnection.HTTP_MOVED_PERM
            || status == HttpURLConnection.HTTP_MOVED_TEMP
            || status == HttpURLConnection.HTTP_SEE_OTHER
            || status == 307
            || status == 308;
    }

    /**
     * The allow-list for this build: the pinned defaults plus the bare hostnames an operator
     * compiled in. A malformed entry rejects the whole list instead of being skipped, so a
     * broken build config fails loudly rather than widening trust.
     */
    public static Set<String> withBuildConfiguredHosts(String rawConfiguredHosts) throws Rejected {
        Set<String> allowed = new LinkedHashSet<>(DEFAULT_ALLOWED_HOSTS);
        if (rawConfiguredHosts == null) {
            return Collections.unmodifiableSet(allowed);
        }
        for (String entry : rawConfiguredHosts.split(",")) {
            String host = entry.trim().toLowerCase(Locale.ROOT);
            if (host.isEmpty()) {
                continue;
            }
            if (!isBareHostname(host)) {
                throw new Rejected("Configured update host is not a bare hostname: " + entry.trim());
            }
            allowed.add(host);
        }
        return Collections.unmodifiableSet(allowed);
    }

    private static void checkTransport(URL url, String label) throws Rejected {
        if (!"https".equalsIgnoreCase(url.getProtocol())) {
            throw new Rejected(label + " must use HTTPS");
        }
        if (url.getUserInfo() != null) {
            throw new Rejected(label + " must not embed credentials");
        }
        int port = url.getPort();
        if (port != -1 && port != HTTPS_PORT) {
            throw new Rejected(label + " must use port 443");
        }
    }

    /** Letters, digits, dots and dashes only, with a registrable-looking dot: no scheme, port or wildcard. */
    private static boolean isBareHostname(String host) {
        if (host.length() > 253 || host.startsWith(".") || host.endsWith(".") || !host.contains(".")) {
            return false;
        }
        for (int index = 0; index < host.length(); index += 1) {
            char value = host.charAt(index);
            boolean allowed = (value >= 'a' && value <= 'z')
                || (value >= '0' && value <= '9')
                || value == '.'
                || value == '-';
            if (!allowed) {
                return false;
            }
        }
        return true;
    }
}
