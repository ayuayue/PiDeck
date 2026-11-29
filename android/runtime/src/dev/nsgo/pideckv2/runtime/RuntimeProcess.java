package dev.nsgo.pideckv2.runtime;

import android.os.Process;
import android.system.Os;
import android.system.OsConstants;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.*;
import java.util.concurrent.*;

// A private setsid wrapper identifies exactly the process tree owned by this launch.
final class RuntimeProcess {
    private final java.lang.Process process;
    private final CountDownLatch identityReady = new CountDownLatch(1);
    private final StringBuilder diagnostic = new StringBuilder();
    private volatile Identity identity;

    private RuntimeProcess(java.lang.Process value) { process = value; }

    static RuntimeProcess start(List<String> command, Map<String,String> environment, File directory) throws Exception {
        List<String> wrapped = new ArrayList<>();
        Collections.addAll(wrapped, "/system/bin/toybox", "setsid", "/system/bin/sh", "-c",
                "printf 'PIDECK_GROUP %s\\n' \"$$\"; exec \"$@\"", "pideck-runtime");
        wrapped.addAll(command);
        ProcessBuilder builder = new ProcessBuilder(wrapped).directory(directory).redirectErrorStream(true);
        builder.environment().putAll(environment);
        RuntimeProcess owned = new RuntimeProcess(builder.start());
        Thread reader = new Thread(() -> owned.drain(), "pideck-runtime-output");
        reader.setDaemon(true); reader.start();
        try {
            if (!owned.identityReady.await(5, TimeUnit.SECONDS) || owned.identity == null) {
                owned.stop();
                throw new IOException("Cannot establish runtime process group: " + owned.diagnostic());
            }
        } catch (InterruptedException interrupted) {
            owned.stop();
            Thread.currentThread().interrupt();
            throw interrupted;
        }
        return owned;
    }

    private void drain() {
        try (InputStream input = process.getInputStream()) {
            ByteArrayOutputStream first = new ByteArrayOutputStream();
            int ch;
            while ((ch = input.read()) >= 0 && ch != '\n') {
                if (first.size() >= 256) throw new IOException("Invalid runtime identity");
                first.write(ch);
            }
            String line = first.toString("UTF-8");
            if (line.startsWith("PIDECK_GROUP ")) {
                long pid = Long.parseLong(line.substring(13).trim());
                Identity candidate = inspect(pid);
                if (candidate != null && candidate.group == pid && candidate.session == pid) identity = candidate;
            } else append(line);
            identityReady.countDown();
            byte[] buffer = new byte[2048]; int count;
            while ((count = input.read(buffer)) >= 0) append(new String(buffer,0,count,StandardCharsets.UTF_8));
        } catch (Exception error) { append(error.getMessage()); }
        finally { identityReady.countDown(); }
    }

    private synchronized void append(String text) {
        if (text == null) return;
        diagnostic.append(text);
        if (diagnostic.length() > 8192) diagnostic.delete(0, diagnostic.length()-8192);
    }
    synchronized String diagnostic() { return diagnostic.toString().trim(); }
    boolean alive() { return process.isAlive(); }
    int waitFor() throws InterruptedException { return process.waitFor(); }

    void stop() {
        boolean interrupted = Thread.interrupted();
        try {
        if (identity == null) {
            try { identityReady.await(500, TimeUnit.MILLISECONDS); }
            catch (InterruptedException canceled) { interrupted = true; }
        }
        Identity root = identity;
        List<Identity> descendants = new ArrayList<>();
        if (root != null && root.matches()) collect(root, descendants, new HashSet<Long>());
        if (root != null && root.matches()) {
            try { Os.kill((int)-root.pid, OsConstants.SIGTERM); } catch (Exception ignored) { }
        } else process.destroy();
        try { if (!process.waitFor(5,TimeUnit.SECONDS)) process.destroyForcibly(); }
        catch (InterruptedException error) { interrupted = true; process.destroyForcibly(); }
        Collections.reverse(descendants);
        for (Identity child : descendants) {
            if (child.matches()) try { Os.kill((int)child.pid,OsConstants.SIGKILL); } catch (Exception ignored) { }
        }
        if (root != null && root.matches()) {
            try { Os.kill((int)-root.pid,OsConstants.SIGKILL); } catch (Exception ignored) { }
        }
        } finally { if (interrupted) Thread.currentThread().interrupt(); }
    }

    private static void collect(Identity parent,List<Identity> out,Set<Long> seen) {
        if (!seen.add(parent.pid) || seen.size()>1024) return;
        Path tasks=Paths.get("/proc/"+parent.pid+"/task");
        try (DirectoryStream<Path> entries=Files.newDirectoryStream(tasks)) {
            for (Path task:entries) {
                Path children=task.resolve("children");
                if (!Files.isRegularFile(children)) continue;
                String list=new String(Files.readAllBytes(children),StandardCharsets.US_ASCII).trim();
                if (list.isEmpty()) continue;
                for (String raw:list.split("\\s+")) {
                    Identity child=inspect(Long.parseLong(raw));
                    if (child!=null && !seen.contains(child.pid)) { out.add(child); collect(child,out,seen); }
                }
            }
        } catch (Exception ignored) { }
    }

    private static final class Identity {
        final long pid,group,session,start;
        Identity(long p,long g,long s,long t) {pid=p;group=g;session=s;start=t;}
        boolean matches() { Identity now=inspect(pid);return now!=null&&now.start==start&&now.group==group; }
    }
    private static Identity inspect(long pid) {
        if (pid<=1 || pid>Integer.MAX_VALUE) return null;
        try {
            Path root=Paths.get("/proc/"+pid);
            List<String> status=Files.readAllLines(root.resolve("status"),StandardCharsets.US_ASCII);
            boolean owned=false;
            for (String line:status) if(line.startsWith("Uid:")) {
                owned=Long.parseLong(line.substring(4).trim().split("\\s+")[0])==Process.myUid();break;
            }
            if(!owned)return null;
            String stat=new String(Files.readAllBytes(root.resolve("stat")),StandardCharsets.US_ASCII);
            int end=stat.lastIndexOf(") ");if(end<0)return null;
            String[] fields=stat.substring(end+2).trim().split("\\s+");
            if(fields.length<20)return null;
            return new Identity(pid,Long.parseLong(fields[2]),Long.parseLong(fields[3]),Long.parseLong(fields[19]));
        }catch(Exception unavailable){return null;}
    }
}
