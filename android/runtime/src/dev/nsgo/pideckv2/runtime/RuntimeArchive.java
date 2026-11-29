package dev.nsgo.pideckv2.runtime;

import org.json.JSONArray;
import org.json.JSONObject;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.*;
import java.util.zip.*;

// A verified runtime is extracted in a fresh directory, never over live data.
final class RuntimeArchive {
    private static final long MAX_EXPANDED_BYTES = 2L * 1024 * 1024 * 1024;
    private static final int MAX_ZIP_ENTRIES = 100000;
    static void extract(File archive, File staging) throws Exception {
        rejectZipSymlinks(archive);
        Path root = staging.toPath().toAbsolutePath().normalize();
        Files.createDirectory(root);
        Set<String> seen = new HashSet<>();
        Set<String> regular = new HashSet<>();
        long expanded = 0;
        int entries = 0;
        try (ZipFile zip = new ZipFile(archive)) {
            Enumeration<? extends ZipEntry> all = zip.entries();
            while (all.hasMoreElements()) {
                ZipEntry entry = all.nextElement();
                if (Thread.currentThread().isInterrupted()) throw new InterruptedIOException("Runtime installation cancelled");
                if (++entries > MAX_ZIP_ENTRIES) throw new SecurityException("Too many archive entries");
                String name = validateArchivePath(entry.getName());
                if (!seen.add(name)) throw new SecurityException("Duplicate archive path");
                if (!allowedArchivePath(name)) throw new SecurityException("Unexpected archive path");
                Path target = root.resolve(name).normalize();
                if (!target.startsWith(root) || target.equals(root)) throw new SecurityException("Archive path escapes staging");
                ensureParents(root, target.getParent());
                if (entry.isDirectory()) {
                    Files.createDirectories(target);
                    continue;
                }
                if (entry.getSize() < 0 || entry.getSize() > MAX_EXPANDED_BYTES) throw new SecurityException("Invalid archive entry size");
                expanded += entry.getSize();
                if (expanded > MAX_EXPANDED_BYTES) throw new SecurityException("Archive expansion limit exceeded");
                try (InputStream in = new BufferedInputStream(zip.getInputStream(entry));
                     FileOutputStream file = new FileOutputStream(target.toFile(), false);
                     BufferedOutputStream out = new BufferedOutputStream(file)) {
                    byte[] buffer = new byte[65536];
                    long count = 0;
                    int n;
                    while ((n = in.read(buffer)) != -1) {
                        if (Thread.currentThread().isInterrupted()) throw new InterruptedIOException("Runtime installation cancelled");
                        count += n;
                        if (count > entry.getSize() || expanded - entry.getSize() + count > MAX_EXPANDED_BYTES)
                            throw new SecurityException("Archive expansion limit exceeded");
                        out.write(buffer, 0, n);
                    }
                    if (count != entry.getSize()) throw new SecurityException("Archive entry size mismatch");
                    out.flush();
                    file.getFD().sync();
                }
                regular.add(name);
            }
        }
        if (!regular.contains("bin/proot") || !regular.contains("runtime-links.json")
                || !regular.contains("rootfs/opt/pideck/install.sh")
                || !regular.contains("rootfs/opt/pideck/pideck-mobile-host")
                || !regular.contains("rootfs/opt/pideck/node/bin/node")
                || !regular.contains("rootfs/opt/pideck/phone.mjs"))
            throw new SecurityException("Runtime archive is missing required files");
        ensureDir(root, "rootfs/dev");
        ensureDir(root, "rootfs/proc");
        ensureDir(root, "rootfs/sys");
        ensureDir(root, "rootfs/home/pideck/.local/share/pideck");
        ensureDir(root, "rootfs/home/pideck/workspace");
        File linksFile = root.resolve("runtime-links.json").toFile();
        JSONObject links;
        try (InputStream in = new FileInputStream(linksFile); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[4096]; int n;
            while ((n = in.read(buffer)) != -1) { if (out.size() + n > 2 * 1024 * 1024) throw new SecurityException("Links manifest too large"); out.write(buffer, 0, n); }
            links = new JSONObject(new String(out.toByteArray(), StandardCharsets.UTF_8));
        }
        if (links.getInt("version") != 1) throw new SecurityException("Unsupported runtime links version");
        JSONArray symlinks = links.getJSONArray("symlinks");
        JSONArray executables = links.getJSONArray("executables");
        Set<String> linkPaths = new HashSet<>();
        for (int i = 0; i < symlinks.length(); i++) {
            JSONObject item = symlinks.getJSONObject(i);
            String rel = validateArchivePath(item.getString("path"));
            String target = item.getString("target");
            if (!allowedRuntimePath(rel) || target.isEmpty() || target.indexOf('\0') >= 0 || target.indexOf('\\') >= 0
                    || !linkPaths.add(rel) || regular.contains(rel)) throw new SecurityException("Invalid runtime symlink");
            Path link = root.resolve(rel).normalize();
            if (!link.startsWith(root)) throw new SecurityException("Symlink path escapes staging");
            if (target.startsWith("/")) {
                if (!rel.startsWith("rootfs/")) throw new SecurityException("Absolute link outside rootfs");
            } else {
                Path resolved = link.getParent().resolve(target).normalize();
                Path boundary = root.resolve(rel.startsWith("rootfs/") ? "rootfs" : rel.startsWith("libexec/") ? "libexec" : rel.startsWith("lib/") ? "lib" : rel.startsWith("share/") ? "share" : "bin").normalize();
                if (!resolved.startsWith(boundary)) throw new SecurityException("Symlink target escapes runtime root");
            }
            for (String file : regular) if (file.startsWith(rel + "/")) throw new SecurityException("Symlink shadows directory");
            for (String parent = parentPath(rel); parent != null; parent = parentPath(parent))
                if (linkPaths.contains(parent)) throw new SecurityException("Symlink parent collision");
        }
        for (int i = 0; i < symlinks.length(); i++) {
            JSONObject item = symlinks.getJSONObject(i);
            Path link = root.resolve(item.getString("path")).normalize();
            ensureParents(root, link.getParent());
            Files.createSymbolicLink(link, java.nio.file.Paths.get(item.getString("target")));
        }
        for (int i = 0; i < executables.length(); i++) {
            String rel = validateArchivePath(executables.getString(i));
            if (!regular.contains(rel)) throw new SecurityException("Executable is not a regular archive file");
            Path file = root.resolve(rel).normalize();
            if (!file.startsWith(root)) throw new SecurityException("Executable escapes staging");
            if (!file.toFile().setExecutable(true, false)) throw new java.io.IOException("Cannot mark runtime file executable");
        }
        File proot = root.resolve("bin/proot").toFile();
        if (!proot.setExecutable(true, false)) throw new java.io.IOException("Cannot mark PRoot executable");
    }

    private static void rejectZipSymlinks(File archive) throws Exception {
        try (RandomAccessFile file = new RandomAccessFile(archive, "r")) {
            long length = file.length();
            int tail = (int) Math.min(length, 65557);
            byte[] bytes = new byte[tail];
            file.seek(length - tail); file.readFully(bytes);
            int eocd = -1;
            for (int i = bytes.length - 22; i >= 0; i--) {
                if (u32(bytes, i) == 0x06054b50L) { eocd = i; break; }
            }
            if (eocd < 0) throw new SecurityException("Invalid ZIP central directory");
            long count = u16(bytes, eocd + 10);
            long centralSize = u32(bytes, eocd + 12);
            long centralOffset = u32(bytes, eocd + 16);
            long absoluteEocd = length - tail + eocd;
            if (count > MAX_ZIP_ENTRIES || centralOffset + centralSize > absoluteEocd)
                throw new SecurityException("Invalid ZIP directory bounds");
            file.seek(centralOffset);
            for (int i = 0; i < count; i++) {
                byte[] header = new byte[46]; file.readFully(header);
                if (u32(header, 0) != 0x02014b50L) throw new SecurityException("Invalid ZIP entry header");
                int madeBy = header[5] & 255;
                long attrs = u32(header, 38);
                int mode = (int) (attrs >>> 16);
                if (madeBy == 3 && (mode & 0170000) == 0120000) throw new SecurityException("ZIP symlink entries are not accepted");
                int name = u16(header, 28), extra = u16(header, 30), comment = u16(header, 32);
                file.seek(file.getFilePointer() + name + extra + comment);
            }
        }
    }

    private static int u16(byte[] b, int p) { return (b[p] & 255) | ((b[p + 1] & 255) << 8); }
    private static long u32(byte[] b, int p) { return (b[p] & 255L) | ((b[p + 1] & 255L) << 8) | ((b[p + 2] & 255L) << 16) | ((b[p + 3] & 255L) << 24); }

    private static String validateArchivePath(String value) {
        if (value == null || value.isEmpty() || value.startsWith("/") || value.startsWith("\\")
                || value.indexOf('\\') >= 0 || value.indexOf('\0') >= 0 || value.matches("^[A-Za-z]:.*"))
            throw new SecurityException("Invalid archive path");
        String trimmed = value.endsWith("/") ? value.substring(0, value.length() - 1) : value;
        if (trimmed.isEmpty()) throw new SecurityException("Invalid archive path");
        for (String part : trimmed.split("/", -1)) if (part.isEmpty() || ".".equals(part) || "..".equals(part))
            throw new SecurityException("Invalid archive path");
        return trimmed;
    }

    private static boolean allowedArchivePath(String name) {
        return name.equals("rootfs") || name.equals("bin") || name.equals("lib") || name.equals("libexec") || name.equals("libexec/proot") || name.equals("licenses") || name.equals("share") || name.equals("runtime-links.json") || name.equals("bin/proot") || name.startsWith("rootfs/")
                || name.startsWith("lib/") || name.startsWith("libexec/proot/") || name.startsWith("licenses/") || name.startsWith("share/");
    }

    private static boolean allowedRuntimePath(String name) {
        return name.startsWith("rootfs/") || name.startsWith("lib/") || name.startsWith("libexec/proot/") || name.startsWith("share/");
    }

    private static String parentPath(String value) {
        int slash = value.lastIndexOf('/');
        return slash < 0 ? null : value.substring(0, slash);
    }

    private static void ensureParents(Path root, Path parent) throws Exception {
        if (parent == null || parent.equals(root)) return;
        Path normalized = parent.normalize();
        if (!normalized.startsWith(root)) throw new SecurityException("Archive write escapes staging");
        Path current = root;
        for (Path part : root.relativize(normalized)) {
            current = current.resolve(part);
            if (Files.exists(current, LinkOption.NOFOLLOW_LINKS)) {
                if (Files.isSymbolicLink(current) || !Files.isDirectory(current, LinkOption.NOFOLLOW_LINKS))
                    throw new SecurityException("Archive parent is not a safe directory");
            } else Files.createDirectory(current);
        }
    }

    private static void ensureDir(Path root, String relative) throws Exception {
        Path path = root.resolve(relative).normalize();
        if (!path.startsWith(root)) throw new SecurityException("Required runtime directory escapes staging");
        ensureParents(root, path);
        if (!Files.exists(path, LinkOption.NOFOLLOW_LINKS)) Files.createDirectory(path);
        else if (Files.isSymbolicLink(path) || !Files.isDirectory(path, LinkOption.NOFOLLOW_LINKS))
            throw new SecurityException("Runtime bind directory is unsafe");
    }

}
