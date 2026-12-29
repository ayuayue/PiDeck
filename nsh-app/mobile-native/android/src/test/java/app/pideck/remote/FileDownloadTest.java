package app.pideck.remote;

import static org.junit.Assert.*;

import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Base64;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 35)
public class FileDownloadTest {
    private static final String PREFIX = "pideck-download://save?projectId=p&path=";
    private static final String LOGIN = "__Host-pideck=" + "x".repeat(43);
    private final Endpoint endpoint = Endpoint.parse("https://desk.lab.ts.net:18443/#pair=00000000");
    private final FileDownload file = FileDownload.parse(PREFIX + "dir%2Fa.txt");

    @Test public void onlyCanonicalProjectFileLinks() {
        assertEquals("文+ #.txt", FileDownload.parse(PREFIX + "%E6%96%87%2B%20%23.txt").name);
        for (String path : new String[]{"", "..", "%2Fetc", "a%2F%2Fb", "%2E%2E%2Fa", "..%2Fa", ".GiT%2Fa",
                "a%00", "%E2%80%AEa", "a%5Cb", "a%3Ab", "a%2F", "a&path=b", "a#b", "a+", "%FF", "a&x=1"}) {
            assertNull(path, FileDownload.parse(PREFIX + path));
        }
        assertNull(FileDownload.parse(PREFIX.replace("save", "user@save") + "a"));
        assertNull(FileDownload.parse(PREFIX.replace("=p", "=") + "a"));
    }

    @Test public void cookieSelectionRejectsAmbiguityAndOtherTransport() {
        String lan = "pideck-lan=" + "y".repeat(43);
        assertEquals(LOGIN, FileDownload.cookie(endpoint, "other=x; " + lan + "; " + LOGIN));
        assertEquals(lan, FileDownload.cookie(Endpoint.parse("http://192.168.1.1:90"), LOGIN + "; " + lan));
        for (String header : new String[]{null, lan, LOGIN + "; " + LOGIN, LOGIN + "\nother", LOGIN + "x"}) {
            assertNull(FileDownload.cookie(endpoint, header));
        }
    }

    private static ByteArrayInputStream json(String data) {
        return new ByteArrayInputStream(("{\"data\":\"" + data + "\",\"mime\":\"application/octet-stream\",\"name\":\"a.txt\"}").getBytes(StandardCharsets.UTF_8));
    }

    @Test public void exactLimitAndOneMoreByteWithSameBase64Length() throws Exception {
        assertEquals(0, file.read(json("")).length);
        assertEquals(FileDownload.LIMIT, file.read(json(Base64.getEncoder().encodeToString(new byte[FileDownload.LIMIT]))).length);
        assertThrows(FileDownload.Rejected.class, () -> file.read(json(Base64.getEncoder().encodeToString(new byte[FileDownload.LIMIT + 1]))));
        assertThrows(FileDownload.Rejected.class, () -> file.read(json("a".repeat(FileDownload.MAX_RESPONSE))));
        assertThrows(IOException.class, () -> file.read(json("????")));
        assertThrows(IOException.class, () -> file.read(json("AA")));
        assertThrows(IOException.class, () -> FileDownload.parse(PREFIX + "other").read(json("AAAA")));
    }

    private static final class Stub extends HttpURLConnection {
        final ByteArrayOutputStream body = new ByteArrayOutputStream();
        Stub(String url, int code) throws Exception { super(new URL(url)); responseCode = code; }
        @Override public void connect() { throw new AssertionError(); }
        @Override public void disconnect() {}
        @Override public boolean usingProxy() { return false; }
        @Override public int getResponseCode() { return responseCode; }
        @Override public ByteArrayOutputStream getOutputStream() { return body; }
        @Override public String getContentType() { return "application/json; charset=utf-8"; }
        @Override public long getContentLengthLong() { return -1; }
        @Override public ByteArrayInputStream getInputStream() { assertEquals(200, responseCode); return json("YQ=="); }
    }

    @Test public void postIsBoundToCurrentOriginAndNeverFollowsRedirectsOrReadsDeniedBodies() throws Exception {
        String url = endpoint.origin + "/api/download";
        Stub request = new Stub(url, 200);
        assertArrayEquals(new byte[]{97}, file.fetch(request, endpoint, LOGIN));
        assertEquals("POST", request.getRequestMethod());
        assertEquals(endpoint.origin, request.getRequestProperty("Origin"));
        assertEquals(LOGIN, request.getRequestProperty("Cookie"));
        assertEquals("application/json", request.getRequestProperty("Content-Type"));
        assertFalse(request.getUseCaches());
        assertTrue(request.getConnectTimeout() > 0 && request.getReadTimeout() > 0);
        var body = new org.json.JSONObject(request.body.toString());
        assertEquals(2, body.length());
        assertEquals("dir/a.txt", body.getString("path"));
        assertEquals("p", body.getString("projectId"));
        for (int status : new int[]{301, 302, 307, 308, 401, 403, 413, 503}) {
            Stub denied = new Stub(url, status);
            assertEquals(status, assertThrows(FileDownload.Rejected.class, () -> file.fetch(denied, endpoint, LOGIN)).status);
            assertFalse(denied.getInstanceFollowRedirects());
        }
        Stub foreign = new Stub(url.replace("desk", "other"), 200);
        assertThrows(IOException.class, () -> file.fetch(foreign, endpoint, LOGIN));
        assertNull(foreign.getRequestProperty("Cookie"));
    }
}
