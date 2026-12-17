package com.pideck.mobile;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

import org.junit.Test;

/**
 * Behavior of the production redirect follower in {@link UpdateDownloadPolicy}.
 *
 * These tests drive the real loop through a fake {@link HttpURLConnection}, so they prove the
 * follower's control flow: which URLs are opened, how often, in what order, and whether a hop
 * is disconnected. They do not perform a TLS handshake, DNS lookup or any network I/O, and
 * they say nothing about how GitHub actually redirects.
 */
public class UpdateDownloadFollowerTest {

    private static final Set<String> HOSTS = new HashSet<>(UpdateDownloadPolicy.DEFAULT_ALLOWED_HOSTS);
    private static final String GITHUB =
        "https://github.com/ayuayue/PiDeck/releases/download/mobile-stable/pideck.apk";
    private static final String ASSET =
        "https://release-assets.githubusercontent.com/github-production-release-asset/1/2?sig=abc";

    private interface Check {
        void run() throws Exception;
    }

    private static URL parse(String raw) {
        try {
            return new URL(raw);
        } catch (Exception error) {
            throw new IllegalArgumentException(raw, error);
        }
    }

    private static void expectRejected(String subject, Check check) {
        try {
            check.run();
            fail("expected rejection: " + subject);
        } catch (UpdateDownloadPolicy.Rejected expected) {
            assertFalse(expected.getMessage() == null || expected.getMessage().isEmpty());
        } catch (Exception unexpected) {
            throw new AssertionError("wrong failure for " + subject, unexpected);
        }
    }

    // ------------------------------------------------------------ the happy path

    @Test
    public void githubReleaseFollowsOneHopToTheFinalAsset() throws Exception {
        FakeNetwork network = new FakeNetwork();
        network.answer(GITHUB, 302, ASSET);
        network.answer(ASSET, 200, null);

        HttpURLConnection finalConnection = UpdateDownloadPolicy.openFollowingRedirects(GITHUB, HOSTS, network);

        assertEquals(Arrays.asList(GITHUB, ASSET), network.opened);
        assertEquals(ASSET, finalConnection.getURL().toString());
        // The redirected hop is done with; only the final connection is left for the caller.
        assertTrue(network.connections.get(0).disconnected);
        assertFalse(network.connections.get(1).disconnected);
    }

    @Test
    public void relativeLocationStaysOnTheVettedOrigin() throws Exception {
        String next = "https://github.com/ayuayue/PiDeck/releases/download/y.apk";
        FakeNetwork network = new FakeNetwork();
        network.answer(GITHUB, 302, "/ayuayue/PiDeck/releases/download/y.apk");
        network.answer(next, 200, null);

        HttpURLConnection finalConnection = UpdateDownloadPolicy.openFollowingRedirects(GITHUB, HOSTS, network);

        assertEquals(Arrays.asList(GITHUB, next), network.opened);
        assertEquals(next, finalConnection.getURL().toString());
        assertEquals("github.com", finalConnection.getURL().getHost());
    }

    // ------------------------------------------------------- untrusted destinations

    @Test
    public void untrustedSecondHopIsNeverOpened() throws Exception {
        FakeNetwork network = new FakeNetwork();
        network.answer(GITHUB, 302, "https://evil.test/pideck.apk");

        expectRejected("untrusted hop", () -> UpdateDownloadPolicy.openFollowingRedirects(GITHUB, HOSTS, network));

        // Only the vetted first hop was opened; the rejected one never reached the factory.
        assertEquals(Collections.singletonList(GITHUB), network.opened);
        assertEquals(1, network.connections.size());
        assertTrue(network.connections.get(0).disconnected);
    }

    @Test
    public void untrustedInitialUrlOpensNothing() throws Exception {
        FakeNetwork network = new FakeNetwork();

        expectRejected(
            "untrusted start",
            () -> UpdateDownloadPolicy.openFollowingRedirects("https://evil.test/x.apk", HOSTS, network)
        );

        assertTrue(network.opened.isEmpty());
        assertTrue(network.connections.isEmpty());
    }

    @Test
    public void redirectToHttpNeverOpensTheNextConnection() throws Exception {
        FakeNetwork network = new FakeNetwork();
        network.answer(GITHUB, 302, "http://release-assets.githubusercontent.com/x.apk");

        expectRejected("http downgrade", () -> UpdateDownloadPolicy.openFollowingRedirects(GITHUB, HOSTS, network));

        assertEquals(Collections.singletonList(GITHUB), network.opened);
        assertTrue(network.connections.get(0).disconnected);
    }

    @Test
    public void redirectWithoutLocationDisconnectsAndRejects() throws Exception {
        FakeNetwork network = new FakeNetwork();
        network.answer(GITHUB, 302, null);

        expectRejected("missing location", () -> UpdateDownloadPolicy.openFollowingRedirects(GITHUB, HOSTS, network));

        assertEquals(Collections.singletonList(GITHUB), network.opened);
        assertEquals(1, network.connections.size());
        assertTrue(network.connections.get(0).disconnected);
    }

    // ---------------------------------------------------------------- redirect cap

    @Test
    public void redirectCycleIsCutOffAfterFiveConnections() throws Exception {
        String first = "https://github.com/loop-a";
        String second = "https://release-assets.githubusercontent.com/loop-b";
        FakeNetwork network = new FakeNetwork();
        network.answer(first, 302, second);
        network.answer(second, 302, first);

        expectRejected("redirect cycle", () -> UpdateDownloadPolicy.openFollowingRedirects(first, HOSTS, network));

        // MAX_REDIRECTS = 4 means five attempts, then the chain is abandoned.
        assertEquals(5, network.opened.size());
        assertEquals(Arrays.asList(first, second, first, second, first), network.opened);
        for (FakeConnection connection : network.connections) {
            assertTrue(connection.disconnected);
        }
    }

    @Test
    public void fiveConnectionsIsTheBoundaryEitherSide() throws Exception {
        List<String> chain = Arrays.asList(
            "https://a.test/0",
            "https://b.test/1",
            "https://c.test/2",
            "https://d.test/3",
            "https://e.test/4"
        );
        Set<String> hosts = new HashSet<>(Arrays.asList("a.test", "b.test", "c.test", "d.test", "e.test"));

        // Four redirects followed by a 200 is still within the cap.
        FakeNetwork accepted = new FakeNetwork();
        for (int index = 0; index < 4; index += 1) {
            accepted.answer(chain.get(index), 302, chain.get(index + 1));
        }
        accepted.answer(chain.get(4), 200, null);
        HttpURLConnection finalConnection =
            UpdateDownloadPolicy.openFollowingRedirects(chain.get(0), hosts, accepted);
        assertEquals(chain.get(4), finalConnection.getURL().toString());
        assertEquals(5, accepted.opened.size());

        // A fifth redirect in a row is refused instead of opened a sixth time.
        FakeNetwork refused = new FakeNetwork();
        for (int index = 0; index < 5; index += 1) {
            refused.answer(chain.get(index), 302, chain.get((index + 1) % chain.size()));
        }
        expectRejected("fifth redirect", () -> UpdateDownloadPolicy.openFollowingRedirects(chain.get(0), hosts, refused));
        assertEquals(5, refused.opened.size());
    }

    // ------------------------------------------------------ transport / status code

    @Test
    public void everyHopIsConfiguredForABoundedUncachedManualDownload() throws Exception {
        FakeNetwork network = new FakeNetwork();
        network.answer(GITHUB, 200, null);

        FakeConnection connection = (FakeConnection) UpdateDownloadPolicy.openFollowingRedirects(
            GITHUB,
            HOSTS,
            network
        );

        assertEquals(15_000, connection.connectTimeout);
        assertEquals(30_000, connection.readTimeout);
        assertEquals(Boolean.FALSE, connection.followRedirects);
        assertEquals("application/octet-stream", connection.headers.get("Accept"));
        assertEquals("no-store", connection.headers.get("Cache-Control"));
    }

    @Test
    public void nonSuccessStatusDisconnectsAndFails() throws Exception {
        FakeNetwork network = new FakeNetwork();
        network.answer(GITHUB, 404, null);

        try {
            UpdateDownloadPolicy.openFollowingRedirects(GITHUB, HOSTS, network);
            fail("expected an IOException for HTTP 404");
        } catch (IOException expected) {
            assertTrue(expected.getMessage(), expected.getMessage().contains("404"));
        }
        assertEquals(Collections.singletonList(GITHUB), network.opened);
        assertTrue(network.connections.get(0).disconnected);
    }

    @Test
    public void failedStatusReadDisconnectsAndPropagates() throws Exception {
        FakeNetwork network = new FakeNetwork();
        network.answer(GITHUB, 200, null).failOnResponseCode = true;

        try {
            UpdateDownloadPolicy.openFollowingRedirects(GITHUB, HOSTS, network);
            fail("expected the transport failure to propagate");
        } catch (IOException expected) {
            assertEquals("connection reset", expected.getMessage());
        }
        assertTrue(network.connections.get(0).disconnected);
    }

    // ------------------------------------------------------------- fake transport

    /** Records what the follower opened so each test can assert on the actual network shape. */
    private static final class FakeNetwork implements UpdateDownloadPolicy.ConnectionFactory {
        private final Map<String, FakeConnection> responses = new HashMap<>();
        final List<String> opened = new ArrayList<>();
        final List<FakeConnection> connections = new ArrayList<>();

        FakeConnection answer(String raw, int status, String location) {
            FakeConnection connection = new FakeConnection(parse(raw), status, location);
            responses.put(raw, connection);
            return connection;
        }

        @Override
        public HttpURLConnection open(URL url) throws IOException {
            String key = url.toString();
            opened.add(key);
            FakeConnection connection = responses.get(key);
            if (connection == null) {
                // Nothing should ever be opened that the test did not plan for.
                throw new IOException("unplanned connection to " + key);
            }
            connections.add(connection);
            return connection;
        }
    }

    private static final class FakeConnection extends HttpURLConnection {
        private final int status;
        private final String location;
        final Map<String, String> headers = new HashMap<>();
        boolean disconnected;
        boolean failOnResponseCode;
        int connectTimeout = -1;
        int readTimeout = -1;
        Boolean followRedirects;

        FakeConnection(URL url, int status, String location) {
            super(url);
            this.status = status;
            this.location = location;
        }

        @Override
        public void connect() {}

        @Override
        public void disconnect() {
            disconnected = true;
        }

        @Override
        public boolean usingProxy() {
            return false;
        }

        @Override
        public int getResponseCode() throws IOException {
            if (failOnResponseCode) {
                throw new IOException("connection reset");
            }
            return status;
        }

        @Override
        public String getHeaderField(String name) {
            return "Location".equalsIgnoreCase(name) ? location : null;
        }

        @Override
        public InputStream getInputStream() {
            return new ByteArrayInputStream(new byte[0]);
        }

        @Override
        public void setConnectTimeout(int timeout) {
            connectTimeout = timeout;
        }

        @Override
        public void setReadTimeout(int timeout) {
            readTimeout = timeout;
        }

        @Override
        public void setInstanceFollowRedirects(boolean follow) {
            followRedirects = follow;
        }

        @Override
        public void setRequestProperty(String key, String value) {
            headers.put(key, value);
        }
    }
}
