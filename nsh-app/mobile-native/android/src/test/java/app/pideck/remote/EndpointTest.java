package app.pideck.remote;

import static org.junit.Assert.*;
import org.junit.Test;

public class EndpointTest {
    @Test public void desktopLinksAndOriginBoundary() {
        Endpoint e = Endpoint.parse(" https://Office.my-net.ts.net:18443/#pair=00001234 ");
        assertFalse(e.lan);
        Endpoint standard = Endpoint.parse("http://10.0.0.1:80");
        assertTrue(standard.allows("http://10.0.0.1/api/"));
        assertNotNull(Endpoint.parse(standard.origin));
        assertTrue(standard.allowsPage("http://10.0.0.1/"));
        assertFalse(standard.allowsPage("http://10.0.0.1/api/"));
        assertTrue(e.allowsPage(e.link));
        assertTrue(e.allowsPage(e.origin + "/"));
        assertFalse(e.allowsPage(e.origin + "/#pair=88888888"));
        assertFalse(e.allowsPage(e.origin + "/any"));
        assertNotNull(Endpoint.parse("https://desk.sub.lab.ts.net:18443/"));
        String maxHost = ("a".repeat(60) + ".").repeat(4) + "xx.ts.net";
        assertNotNull(Endpoint.parse("https://" + maxHost + ":18443/#pair=12345678"));
        assertNull(Endpoint.parse("https://a" + maxHost + ":18443"));
        assertEquals("https://office.my-net.ts.net:18443", e.origin);
        assertEquals(e.origin + "/#pair=00001234", e.link);
        assertTrue(e.allows(e.origin + "/api/pair"));
        assertFalse(e.allows(e.origin + "@other.ts.net/"));
        assertFalse(e.allows(e.origin + "0/"));
        assertFalse(e.allows("file:///etc"));
        for (String host : new String[]{"10.0.0.1", "172.16.0.1", "172.31.255.254", "192.168.0.7"}) {
            Endpoint lan = Endpoint.parse("http://" + host + ":65535");
            assertTrue(lan.lan);
            assertNotNull(Endpoint.parse(lan.origin));
        }
    }

    @Test public void invalidAddressesAndPairingData() {
        for (String value : new String[]{null, "", "http://127.0.0.1:123", "http://172.32.0.1:123", "http://172.15.0.1:123",
                "http://10.0.0.256:1", "http://10.00.0.1:1", "http://192.169.0.1:1", "http://10.1:1", "http://10.0.0.1:65536",
                "http://10.0.0.1:0", "http://10.0.0.1:080", "http://10.0.0.1:80#pair=12345678", "https://a.b.ts.net:18443.example.org/", "https://a.b.ts.net", "https://a.b.ts.net:443",
                "https://user@a.b.ts.net:18443/", "http://a.b.ts.net:18443", "http://user@10.0.0.1:1/", "//10.0.0.1:1",
                "https://a.b.ts.net:18443/../", "http://10.0.0.1:1/?pair=12345678", "http://10.0.0.1:1/#pair=1234567",
                "http://10.0.0.1:1/#pair=12345678&x", "http://10.0.0.1:1/\\test", "http://10.0.0.1:1/#pair=１２３４５６７８"}) {
            assertNull(value, Endpoint.parse(value));
        }
    }
}
