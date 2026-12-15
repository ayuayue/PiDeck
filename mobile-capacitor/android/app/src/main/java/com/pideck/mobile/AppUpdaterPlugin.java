package com.pideck.mobile;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Collections;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Self-update bridge for the Android app.
 *
 * The web layer decides *whether* an update is offered (trusted HTTPS manifest, newer version,
 * pinned size + SHA-256). This plugin enforces the same facts again before anything is installed:
 * it re-downloads over HTTPS, checks the byte count and digest, confirms the APK belongs to this
 * package with a higher versionCode, and requires the signing certificate to match the installed
 * app. Installation always goes through the system package installer, so the system shows its own confirmation
 * dialog - PiDeck never installs anything silently.
 */
@CapacitorPlugin(name = "AppUpdater")
public class AppUpdaterPlugin extends Plugin {

    private static final int DOWNLOAD_ATTEMPTS = 3;
    private static final int MAX_REDIRECTS = 4;
    private static final int CONNECT_TIMEOUT_MS = 15_000;
    private static final int READ_TIMEOUT_MS = 30_000;
    private static final long MAX_APK_BYTES = 300L * 1024 * 1024;
    private static final String APK_CACHE_DIR = "updates";

    private final AtomicBoolean busy = new AtomicBoolean(false);
    private ExecutorService executor;

    @Override
    protected void handleOnDestroy() {
        if (executor != null) {
            executor.shutdownNow();
            executor = null;
        }
        super.handleOnDestroy();
    }

    @PluginMethod
    public void getInfo(PluginCall call) {
        Context context = getContext();
        try {
            PackageInfo info = context.getPackageManager().getPackageInfo(context.getPackageName(), 0);
            JSObject result = new JSObject();
            result.put("platform", "android");
            result.put("appId", context.getPackageName());
            result.put("versionName", info.versionName == null ? "" : info.versionName);
            result.put("versionCode", versionCodeOf(info));
            result.put("installPackagesAllowed", canInstallPackages(context));
            call.resolve(result);
        } catch (PackageManager.NameNotFoundException error) {
            call.reject("Could not read the installed package", "unsupported-platform");
        }
    }

    @PluginMethod
    public void openInstallSettings(PluginCall call) {
        try {
            Intent intent = new Intent(
                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:" + getContext().getPackageName())
            );
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            call.resolve();
        } catch (Exception error) {
            call.reject("Could not open the install permission settings", "install-permission", error);
        }
    }

    @PluginMethod
    public void openStore(PluginCall call) {
        call.reject("Android updates are installed in-app; store links are only used on iOS", "unsupported-platform");
    }

    @PluginMethod
    public void downloadAndInstall(PluginCall call) {
        final String url = call.getString("url");
        final String sha256 = call.getString("sha256");
        // JSON numbers within the 300 MiB cap arrive as Integer, not Long.
        final Integer size = call.getInt("size");
        final Integer expectedVersionCode = call.getInt("versionCode");

        if (url == null || sha256 == null || size == null || expectedVersionCode == null) {
            call.reject("Missing update parameters", "download-failed");
            return;
        }
        if (sha256.length() != 64 || !sha256.matches("[0-9a-fA-F]{64}")) {
            call.reject("Invalid SHA-256 digest", "download-checksum");
            return;
        }
        if (size <= 0 || size > MAX_APK_BYTES) {
            call.reject("Invalid package size", "download-size");
            return;
        }
        if (!isHttpsUrl(url)) {
            call.reject("Updates must be downloaded over HTTPS", "download-failed");
            return;
        }
        if (!canInstallPackages(getContext())) {
            call.reject("PiDeck is not allowed to install unknown apps", "install-permission");
            return;
        }
        if (!busy.compareAndSet(false, true)) {
            call.reject("Another update download is already running", "download-failed");
            return;
        }

        if (executor == null) {
            executor = Executors.newSingleThreadExecutor();
        }
        final ExecutorService worker = executor;
        try {
            worker.execute(() -> {
                try {
                    File apk = download(url, size, sha256.toLowerCase(Locale.ROOT));
                    verifyPackage(apk, expectedVersionCode);
                    openInstaller(apk);
                    call.resolve(new JSObject().put("status", "installer-opened"));
                } catch (UpdateFailure failure) {
                    call.reject(failure.getMessage(), failure.code);
                } catch (Exception error) {
                    call.reject(error.getMessage() == null ? "Update failed" : error.getMessage(), "download-failed", error);
                } finally {
                    busy.set(false);
                }
            });
        } catch (RuntimeException error) {
            // The executor was shut down with the activity between the null check and here.
            busy.set(false);
            call.reject("Could not start the update download", "download-failed", error);
        }
    }

    // ---------------------------------------------------------------- download

    private File download(String url, long expectedSize, String expectedSha256) throws Exception {
        Context context = getContext();
        File directory = new File(context.getCacheDir(), APK_CACHE_DIR);
        if (!directory.isDirectory() && !directory.mkdirs()) {
            throw new UpdateFailure("download-failed", "Could not create the update cache directory");
        }
        File target = new File(directory, "pideck-update.apk");

        IOException lastError = null;
        for (int attempt = 1; attempt <= DOWNLOAD_ATTEMPTS; attempt += 1) {
            // A partial file from a failed attempt must never be reused.
            if (target.exists() && !target.delete()) {
                throw new UpdateFailure("download-failed", "Could not clear the previous download");
            }
            try {
                fetchToFile(url, target, expectedSize);
                long actualSize = target.length();
                if (actualSize != expectedSize) {
                    throw new UpdateFailure(
                        "download-size",
                        "Downloaded " + actualSize + " bytes, expected " + expectedSize
                    );
                }
                String digest = sha256Of(target);
                if (!digest.equals(expectedSha256)) {
                    throw new UpdateFailure("download-checksum", "SHA-256 mismatch");
                }
                return target;
            } catch (UpdateFailure failure) {
                throw failure;
            } catch (IOException error) {
                lastError = error;
                if (attempt < DOWNLOAD_ATTEMPTS) {
                    sleepQuietly(800L * attempt);
                }
            }
        }
        throw new UpdateFailure(
            "download-failed",
            lastError == null ? "Download failed" : lastError.getMessage()
        );
    }

    private void fetchToFile(String url, File target, long expectedSize) throws IOException, UpdateFailure {
        HttpURLConnection connection = openFollowingRedirects(url);
        try {
            long contentLength = connection.getContentLengthLong();
            if (contentLength > 0 && contentLength != expectedSize) {
                throw new UpdateFailure(
                    "download-size",
                    "Server reports " + contentLength + " bytes, manifest pins " + expectedSize
                );
            }

            long progressStep = Math.max(expectedSize / 20, 256L * 1024);
            long nextReport = progressStep;
            long received = 0;
            try (InputStream input = connection.getInputStream();
                 FileOutputStream output = new FileOutputStream(target)) {
                byte[] buffer = new byte[64 * 1024];
                int read;
                while ((read = input.read(buffer)) != -1) {
                    received += read;
                    if (received > expectedSize) {
                        throw new UpdateFailure("download-size", "Package is larger than the manifest pins");
                    }
                    output.write(buffer, 0, read);
                    if (received >= nextReport || received == expectedSize) {
                        emitProgress(received, expectedSize);
                        nextReport = received + progressStep;
                    }
                }
                output.flush();
                output.getFD().sync();
            }
            emitProgress(received, expectedSize);
        } finally {
            connection.disconnect();
        }
    }

    /**
     * Follow redirects by hand. A Git forge release download hops across HTTPS asset hosts and
     * the runtime's automatic follower accepts whatever it is pointed at; every hop is checked
     * here instead: HTTPS only, no embedded credentials, and a bounded chain. Integrity still
     * rests on the pinned digest plus the package/signature check after the download.
     */
    private HttpURLConnection openFollowingRedirects(String raw) throws IOException, UpdateFailure {
        URL current = new URL(raw);
        for (int hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
            if (!"https".equalsIgnoreCase(current.getProtocol())
                || current.getHost() == null
                || current.getHost().isEmpty()
                || current.getUserInfo() != null) {
                throw new UpdateFailure("download-failed", "Update URL must be HTTPS without credentials");
            }
            HttpURLConnection connection = (HttpURLConnection) current.openConnection();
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
            if (status == HttpURLConnection.HTTP_MOVED_PERM
                || status == HttpURLConnection.HTTP_MOVED_TEMP
                || status == HttpURLConnection.HTTP_SEE_OTHER
                || status == 307
                || status == 308) {
                String location = connection.getHeaderField("Location");
                connection.disconnect();
                if (location == null || location.trim().isEmpty()) {
                    throw new UpdateFailure("download-failed", "Update redirect has no location");
                }
                current = new URL(current, location);
                continue;
            }
            if (status < 200 || status >= 300) {
                connection.disconnect();
                throw new IOException("HTTP " + status);
            }
            return connection;
        }
        throw new UpdateFailure("download-failed", "Too many update redirects");
    }

    private void emitProgress(long received, long total) {
        JSObject progress = new JSObject();
        progress.put("received", received);
        progress.put("total", total);
        notifyListeners("downloadProgress", progress);
    }

    // ------------------------------------------------------------- validation

    private void verifyPackage(File apk, int expectedVersionCode) throws UpdateFailure {
        Context context = getContext();
        PackageManager manager = context.getPackageManager();
        String packageName = context.getPackageName();
        int flags = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
            ? PackageManager.GET_SIGNING_CERTIFICATES
            : PackageManager.GET_SIGNATURES;

        PackageInfo archive = manager.getPackageArchiveInfo(apk.getAbsolutePath(), flags);
        if (archive == null || archive.packageName == null) {
            throw new UpdateFailure("apk-unreadable", "The download is not a readable APK");
        }
        if (!packageName.equals(archive.packageName)) {
            throw new UpdateFailure("package-mismatch", "The APK belongs to " + archive.packageName);
        }
        if (versionCodeOf(archive) != expectedVersionCode) {
            throw new UpdateFailure("version-mismatch", "The APK versionCode does not match the manifest");
        }

        try {
            PackageInfo installed = manager.getPackageInfo(packageName, flags);
            if (versionCodeOf(archive) <= versionCodeOf(installed)) {
                throw new UpdateFailure("version-not-newer", "The APK is not newer than the installed app");
            }
            Set<String> installedCerts = certificateDigests(installed);
            Set<String> archiveCerts = certificateDigests(archive);
            if (installedCerts.isEmpty() || !installedCerts.equals(archiveCerts)) {
                throw new UpdateFailure("signature-mismatch", "The APK is signed with a different certificate");
            }
        } catch (PackageManager.NameNotFoundException error) {
            throw new UpdateFailure("unsupported-platform", "The installed package could not be read");
        } catch (NoSuchAlgorithmException error) {
            throw new UpdateFailure("signature-mismatch", "SHA-256 is unavailable on this device");
        }
    }

    private static Set<String> certificateDigests(PackageInfo info) throws NoSuchAlgorithmException {
        Signature[] signatures = null;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && info.signingInfo != null) {
            signatures = info.signingInfo.getApkContentsSigners();
        }
        if (signatures == null) {
            // Deprecated but the only source on API 26/27.
            signatures = info.signatures;
        }
        if (signatures == null || signatures.length == 0) {
            return Collections.emptySet();
        }
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        Set<String> result = new HashSet<>();
        for (Signature signature : signatures) {
            result.add(toHex(digest.digest(signature.toByteArray())));
        }
        return result;
    }

    private static long versionCodeOf(PackageInfo info) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            return info.getLongVersionCode();
        }
        return info.versionCode;
    }

    private static String sha256Of(File file) throws IOException, NoSuchAlgorithmException {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        try (InputStream input = new FileInputStream(file)) {
            byte[] buffer = new byte[64 * 1024];
            int read;
            while ((read = input.read(buffer)) != -1) {
                digest.update(buffer, 0, read);
            }
        }
        return toHex(digest.digest());
    }

    private static String toHex(byte[] bytes) {
        StringBuilder builder = new StringBuilder(bytes.length * 2);
        for (byte value : bytes) {
            builder.append(String.format(Locale.ROOT, "%02x", value));
        }
        return builder.toString();
    }

    // --------------------------------------------------------------- install

    private void openInstaller(File apk) throws UpdateFailure {
        Context context = getContext();
        // Hand a temporary read grant to the actual installer. No mutable pending intent,
        // no silent install and no session left dangling when the user cancels.
        Uri uri = androidx.core.content.FileProvider.getUriForFile(context, context.getPackageName() + ".fileprovider", apk);
        Intent intent = new Intent(Intent.ACTION_VIEW)
            .setDataAndType(uri, "application/vnd.android.package-archive")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            context.startActivity(intent);
        } catch (android.content.ActivityNotFoundException | SecurityException error) {
            throw new UpdateFailure("install-failed", "System package installer unavailable");
        }
    }

    // --------------------------------------------------------------- helpers

    private static boolean canInstallPackages(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            return true;
        }
        return context.getPackageManager().canRequestPackageInstalls();
    }

    private static boolean isHttpsUrl(String raw) {
        try {
            URL url = new URL(raw);
            return "https".equalsIgnoreCase(url.getProtocol())
                && url.getHost() != null
                && !url.getHost().isEmpty()
                && url.getUserInfo() == null;
        } catch (Exception error) {
            return false;
        }
    }

    private static void sleepQuietly(long millis) {
        try {
            Thread.sleep(millis);
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
        }
    }

    private static final class UpdateFailure extends Exception {
        final String code;

        UpdateFailure(String code, String message) {
            super(message);
            this.code = code;
        }
    }
}
