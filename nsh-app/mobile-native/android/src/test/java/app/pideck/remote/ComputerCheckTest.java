package app.pideck.remote;

import static org.junit.Assert.*;

import java.io.IOException;
import java.net.HttpURLConnection;
import java.net.URL;
import org.junit.Test;

public class ComputerCheckTest {
    private static final class Stub extends HttpURLConnection {
        boolean closed;
        String marker;
        Stub(int status, String marker) throws IOException {
            super(new URL("https://computer.lab.ts.net:18443/icon.svg"));
            responseCode = status;
            this.marker = marker;
        }
        @Override public void connect() { throw new AssertionError("No network in unit tests"); }
        @Override public void disconnect() { closed = true; }
        @Override public boolean usingProxy() { return false; }
        @Override public int getResponseCode() throws IOException {
            assertEquals("GET", getRequestMethod());
            assertNull(getRequestProperty("Cookie"));
            assertFalse(getInstanceFollowRedirects());
            assertFalse(getUseCaches());
            assertTrue(getReadTimeout() > 0 && getConnectTimeout() > 0);
            if (responseCode < 0) throw new IOException();
            return responseCode;
        }
        @Override public String getHeaderField(String name) {
            assertEquals("X-PiDeck-Remote", name);
            return marker;
        }
    }

    @Test public void onlyMatchingRemotePageIsReachable() throws IOException {
        assertTrue(ComputerCheck.available(new Stub(200, "1")));
        assertFalse(ComputerCheck.available(new Stub(200, null)));
        assertFalse(ComputerCheck.available(new Stub(302, "1")));
        Stub failed = new Stub(-1, null);
        assertThrows(IOException.class, () -> ComputerCheck.available(failed));
        assertTrue(failed.closed);
    }

    @Test public void rejectsNonOriginOrUntrustedAddressBeforeConnecting() {
        assertFalse(ComputerCheck.check("https://example.invalid"));
        assertFalse(ComputerCheck.check("https://computer.lab.ts.net:18443/#pair=00000000"));
        assertFalse(ComputerCheck.check("http://192.168.0.1:80/api/ping"));
    }
}
