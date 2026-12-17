package com.pideck.mobile;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.net.URL;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;

import org.junit.Test;

/**
 * The self-updater must only ever connect to the pinned GitHub release chain, no matter what
 * the WebView hands it in the manifest URL, the APK URL or a redirect Location header.
 */
public class UpdateDownloadPolicyTest {

    private static final Set<String> HOSTS = new HashSet<>(UpdateDownloadPolicy.DEFAULT_ALLOWED_HOSTS);

    private interface Check {
        void run() throws Exception;
    }

    private static URL url(String raw) throws Exception {
        return new URL(raw);
    }

    private static void assertRejected(String subject, Check check) {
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
    public void pinnedGithubHostsAreAccepted() throws Exception {
        for (String host : Arrays.asList(
            "github.com",
            "release-assets.githubusercontent.com",
            "objects.githubusercontent.com",
            "github-releases.githubusercontent.com",
            "atomgit.com",
            "gitcode.com",
            "file.atomgit.com",
            "file.gitcode.com"
        )) {
            UpdateDownloadPolicy.validateHop(url("https://" + host + "/ayuayue/PiDeck/releases/download/x.apk"), HOSTS);
        }
    }

    @Test
    public void releaseDownloadHopsFromGithubToReleaseAssets() throws Exception {
        URL apk = url("https://github.com/ayuayue/PiDeck/releases/download/mobile-stable/pideck.apk");
        UpdateDownloadPolicy.validateHop(apk, HOSTS);

        // What GitHub answers: the asset host for that release, signed, then maybe one more hop.
        URL signed = UpdateDownloadPolicy.resolveRedirect(
            apk,
            "https://release-assets.githubusercontent.com/github-production-release-asset/1/2?sig=abc"
        );
        assertEquals("release-assets.githubusercontent.com", signed.getHost());
        UpdateDownloadPolicy.validateHop(signed, HOSTS);

        URL blob = UpdateDownloadPolicy.resolveRedirect(signed, "https://objects.githubusercontent.com/blob/1");
        assertEquals("objects.githubusercontent.com", blob.getHost());
        UpdateDownloadPolicy.validateHop(blob, HOSTS);

        // A path-relative Location keeps the already vetted HTTPS origin.
        URL sameHost = UpdateDownloadPolicy.resolveRedirect(apk, "/ayuayue/PiDeck/releases/download/y.apk");
        assertEquals("github.com", sameHost.getHost());
        assertEquals("https", sameHost.getProtocol());
        UpdateDownloadPolicy.validateHop(sameHost, HOSTS);
    }

    @Test
    public void explicitHttpsPortIsAccepted() throws Exception {
        UpdateDownloadPolicy.validateHop(url("https://github.com:443/x.apk"), HOSTS);
    }

    // ------------------------------------------------------- untrusted destinations

    @Test
    public void untrustedAndLookAlikeHostsAreRejected() throws Exception {
        for (String raw : Arrays.asList(
            "https://evil.test/x.apk",
            "https://github.com.evil.test/x.apk",
            "https://evil-github.com/x.apk",
            "https://mygithub.com/x.apk",
            "https://github.com./x.apk",
            "https://user.github.com/x.apk"
        )) {
            assertRejected(raw, () -> UpdateDownloadPolicy.validateHop(url(raw), HOSTS));
        }
    }

    @Test
    public void plainHttpIsRejected() throws Exception {
        URL insecure = url("http://github.com/x.apk");
        assertRejected("http", () -> UpdateDownloadPolicy.validateHop(insecure, HOSTS));
    }

    @Test
    public void embeddedCredentialsAreRejected() throws Exception {
        URL userPass = url("https://user:secret@github.com/x.apk");
        assertEquals("github.com", userPass.getHost());
        assertRejected("user:pass", () -> UpdateDownloadPolicy.validateHop(userPass, HOSTS));

        // The classic confusion: the allowed name sits in the user-info, the host is the attacker.
        URL confusing = url("https://github.com@evil.test/x.apk");
        assertEquals("evil.test", confusing.getHost());
        assertRejected("host confusion", () -> UpdateDownloadPolicy.validateHop(confusing, HOSTS));
    }

    @Test
    public void nonDefaultPortIsRejected() throws Exception {
        URL devPort = url("https://github.com:8443/x.apk");
        assertRejected("8443", () -> UpdateDownloadPolicy.validateHop(devPort, HOSTS));
    }

    // ----------------------------------------------------------- redirect handling

    @Test
    public void redirectWithoutLocationIsRejected() throws Exception {
        URL current = url("https://github.com/x.apk");
        for (String location : Arrays.asList(null, "", "   ")) {
            assertRejected("missing location", () -> UpdateDownloadPolicy.resolveRedirect(current, location));
        }
    }

    @Test
    public void redirectDowngradeToHttpIsRejected() throws Exception {
        URL current = url("https://github.com/x.apk");
        assertRejected(
            "http hop",
            () -> UpdateDownloadPolicy.resolveRedirect(current, "http://release-assets.githubusercontent.com/x.apk")
        );
        assertRejected(
            "relative hop keeps the downgraded scheme",
            () -> UpdateDownloadPolicy.resolveRedirect(url("http://github.com/x.apk"), "/x.apk")
        );
    }

    @Test
    public void redirectWithCredentialsOrOddPortIsRejected() throws Exception {
        URL current = url("https://github.com/x.apk");
        assertRejected(
            "credentials",
            () -> UpdateDownloadPolicy.resolveRedirect(current, "https://u:p@release-assets.githubusercontent.com/x")
        );
        assertRejected(
            "8443",
            () -> UpdateDownloadPolicy.resolveRedirect(current, "https://objects.githubusercontent.com:8443/x")
        );
    }

    @Test
    public void redirectToUntrustedHostIsOnlyASyntacticResolve() throws Exception {
        URL current = url("https://github.com/x.apk");
        URL next = UpdateDownloadPolicy.resolveRedirect(current, "https://evil.test/x.apk");
        assertEquals("https://evil.test/x.apk", next.toString());
        // The plugin validates every resolved hop before opening it; this is that gate.
        assertRejected("host check", () -> UpdateDownloadPolicy.validateHop(next, HOSTS));
    }

    // ------------------------------------------------------- build-configured hosts

    @Test
    public void buildConfiguredHostsExtendButNeverReplaceTheDefaults() throws Exception {
        Set<String> merged = UpdateDownloadPolicy.withBuildConfiguredHosts(
            " updates.example.test , ,assets.example.test "
        );
        assertTrue(merged.containsAll(UpdateDownloadPolicy.DEFAULT_ALLOWED_HOSTS));
        assertTrue(merged.contains("updates.example.test"));
        assertTrue(merged.contains("assets.example.test"));
        assertEquals(UpdateDownloadPolicy.DEFAULT_ALLOWED_HOSTS.size() + 2, merged.size());

        UpdateDownloadPolicy.validateHop(url("https://updates.example.test/app.apk"), merged);
        assertRejected(
            "still rejects anything else",
            () -> UpdateDownloadPolicy.validateHop(url("https://other.example.test/app.apk"), merged)
        );
    }

    @Test
    public void buildConfiguredHostListThatIsNotBareHostnamesIsRejected() throws Exception {
        for (String raw : Arrays.asList(
            "evil.test/path",
            "*.evil.test",
            "https://evil.test",
            "evil.test:8443",
            "localhost",
            "ja@evil.test"
        )) {
            assertRejected(raw, () -> UpdateDownloadPolicy.withBuildConfiguredHosts(raw));
        }
        assertTrue(UpdateDownloadPolicy.withBuildConfiguredHosts(null)
            .containsAll(UpdateDownloadPolicy.DEFAULT_ALLOWED_HOSTS));
    }

    /** Guards the Gradle wiring: the field must exist and must not drop the pinned defaults. */
    @Test
    public void buildConfigCarriesTheCompiledInHostList() throws Exception {
        Set<String> allowed = UpdateDownloadPolicy.withBuildConfiguredHosts(BuildConfig.UPDATE_FEED_HOSTS);
        assertTrue(allowed.containsAll(UpdateDownloadPolicy.DEFAULT_ALLOWED_HOSTS));
    }
}
