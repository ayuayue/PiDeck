package app.pideck.remote;

import java.net.URI;
import java.util.Locale;
import java.util.regex.Pattern;

/** Only accept the two address formats emitted by the desktop. Never persist the fragment. */
final class Endpoint {
    private static final String LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
    private static final Pattern TAILNET = Pattern.compile("(?:" + LABEL + "\\.){2,}ts\\.net");
    private static final Pattern IP = Pattern.compile("(?:0|[1-9][0-9]{0,2})(?:\\.(?:0|[1-9][0-9]{0,2})){3}");
    final String origin;
    final String link;
    final boolean lan;

    private Endpoint(String origin, String fragment, boolean lan) {
        this.origin = origin;
        this.link = origin + "/" + (fragment == null ? "" : "#" + fragment);
        this.lan = lan;
    }

    static Endpoint parse(String raw) {
        if (raw == null || raw.length() > 282) return null;
        try {
            URI uri = URI.create(raw.trim());
            String host = uri.getHost();
            String fragment = uri.getRawFragment();
            if (host == null || host.length() > 253 || !(host + ":" + uri.getPort()).equals(uri.getRawAuthority())
                    || uri.getRawQuery() != null || !uri.getRawPath().matches("/?")
                    || (fragment != null && (!uri.getRawPath().equals("/") || !fragment.matches("pair=[0-9]{8}")))) return null;
            host = host.toLowerCase(Locale.ROOT);
            if ("https".equalsIgnoreCase(uri.getScheme()) && uri.getPort() == 18443 && TAILNET.matcher(host).matches()) {
                return new Endpoint("https://" + host + ":18443", fragment, false);
            }
            if (!"http".equalsIgnoreCase(uri.getScheme()) || uri.getPort() < 1 || uri.getPort() > 65535
                    || !IP.matcher(host).matches()) return null;
            String[] octets = host.split("\\.");
            for (String octet : octets) if (Integer.parseInt(octet) > 255) return null;
            int second = Integer.parseInt(octets[1]);
            if (!(octets[0].equals("10") || (octets[0].equals("172") && second >= 16 && second <= 31)
                    || (octets[0].equals("192") && second == 168))) return null;
            return new Endpoint("http://" + host + ":" + uri.getPort(), fragment, true);
        } catch (IllegalArgumentException ignored) {
            return null;
        }
    }

    boolean allowsPage(String url) {
        if (url == null) return false;
        if (url.equals(origin) || url.equals(origin + "/") || url.equals(link)) return true;
        if (!lan || !origin.endsWith(":80")) return false;
        String base = origin.substring(0, origin.length() - 3);
        return url.equals(base) || url.equals(base + "/") || url.equals(base + link.substring(origin.length()));
    }

    boolean allows(String url) {
        if (url == null) return false;
        if (url.startsWith(origin + "/") || url.equals(origin)) return true;
        // WebView drops the explicit default port.
        return lan && origin.endsWith(":80") && url.startsWith(origin.substring(0, origin.length() - 3) + "/");
    }
}
