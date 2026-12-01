package dev.nsgo.pideckv2.runtime;

import android.app.*;
import android.content.Intent;
import android.net.*;
import android.os.*;
import org.json.JSONObject;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.security.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicBoolean;

public final class RuntimeService extends Service {
    static final String ACTION_INSTALL="dev.nsgo.pideckv2.runtime.INSTALL";
    static final String ACTION_IMPORT="dev.nsgo.pideckv2.runtime.IMPORT";
    static final String ACTION_START="dev.nsgo.pideckv2.runtime.START";
    static final String ACTION_STOP="dev.nsgo.pideckv2.runtime.STOP";
    static final String ACTION_UPDATE="dev.nsgo.pideckv2.runtime.UPDATE";
    private static final int NOTIFICATION_ID=4208;
    private static final long MAX_DOWNLOAD=1024L*1024*1024;
    private static volatile RuntimeService current;
    private final ExecutorService work=Executors.newSingleThreadExecutor();
    private final ScheduledExecutorService health=Executors.newSingleThreadScheduledExecutor();
    private final AtomicBoolean busy=new AtomicBoolean(false);
    private final java.util.concurrent.atomic.AtomicLong operationEpoch=new java.util.concurrent.atomic.AtomicLong();
    private final Object lifecycle=new Object();
    private final IBinder binder=new LocalBinder();
    private volatile Future<?> operation;
    private volatile HttpURLConnection download;
    private volatile InputStream activeInput;
    private volatile RuntimeProcess child;
    private volatile PhoneBridge bridge;
    private volatile boolean enabled,ready,stopping,installed,initialized;
    private volatile String status,hostToken,phoneToken;

    public final class LocalBinder extends Binder {
        public String getConnectionUri(){return ready ? connectionUri() : null;}
        public boolean isPhoneControlEnabled(){return isControlEnabled();}
        public void setPhoneControlEnabled(boolean value){RuntimeService.this.setPhoneControlEnabled(value);}
        public boolean isHostStarted(){return ready;}
        public String getStatusText(){return status;}
        public boolean isBusy(){return !initialized||busy.get()||stopping;}
        public boolean isInstalled(){return installed;}
        public String getDiagnostic(){RuntimeProcess owned=child;return owned==null?"":owned.diagnostic();}
        public void importConfiguration(String name,String content){
            if(!name.equals("auth.json")&&!name.equals("models.json"))throw new IllegalArgumentException("Unsupported configuration");
            enqueue(()->{
                if(ready)throw new IOException("Stop the local runtime before importing configuration");
                byte[] bytes=content.getBytes(StandardCharsets.UTF_8);
                if(bytes.length>1024*1024)throw new IOException("Configuration exceeds 1 MiB");
                new JSONObject(content);
                File directory=new File(getFilesDir(),"data/agent");Files.createDirectories(directory.toPath());
                File file=new File(directory,name);atomicWrite(file,bytes);
                android.system.Os.chmod(file.getAbsolutePath(),0600);
                status=RuntimeText.get(RuntimeService.this,"import_done");
            });
        }
        public String getConnectionLink(){return ready ? "http://127.0.0.1:18789/?token="+hostToken : null;}
    }
    static RuntimeService current(){return current;}

    @Override public void onCreate(){super.onCreate();current=this;status=RuntimeText.get(this, "runtime_stopped");createChannel();
        work.submit(()->{try{recoverRuntime();installed=new File(getFilesDir(),"runtime/installed.json").isFile();}catch(IOException error){failure(error);}finally{initialized=true;}});
    }
    @Override public IBinder onBind(Intent intent){return binder;}
    @Override public int onStartCommand(Intent intent,int flags,int id){
        if(intent==null){stopSelf(id);return START_NOT_STICKY;}
        startForeground(NOTIFICATION_ID,notification());
        String action=intent.getAction();
        if(ACTION_STOP.equals(action)){stopRuntime();return START_NOT_STICKY;}
        if(stopping){return START_NOT_STICKY;}
        if(ACTION_INSTALL.equals(action)||ACTION_UPDATE.equals(action)) enqueue(()->{installRuntime(null);startHost();});
        else if(ACTION_IMPORT.equals(action)&&intent.getData()!=null) enqueue(()->installRuntime(intent.getData()));
        else if(ACTION_START.equals(action)) enqueue(this::startHost);
        return START_NOT_STICKY;
    }
    @Override public void onDestroy(){
        enabled=false;ready=false;stopping=true;RuntimeAccessibilityService.invalidateControl();
        Future<?> task=operation;if(task!=null)task.cancel(true);
        work.shutdownNow();health.shutdownNow();
        new Thread(()->{closeInput();closeBridge();stopChild();},"pideck-runtime-shutdown").start();
        if(current==this)current=null;
        super.onDestroy();
    }
    void setPhoneControlEnabled(boolean value){
        if(!value){enabled=false;RuntimeAccessibilityService.invalidateControl();return;}
        enabled=ready&&!stopping&&bridge!=null&&RuntimeAccessibilityService.isConnected();
    }
    boolean isPhoneControlEnabled(){return isControlEnabled();}
    private boolean isControlEnabled(){return enabled&&ready&&!stopping;}
    private void revoke(){enabled=false;RuntimeAccessibilityService.invalidateControl();}
    private void state(String label){status=RuntimeText.get(this,label);}
    private void failure(Exception error){status=RuntimeText.get(this, "runtime_failed")+": "+bounded(error.getMessage());}
    private static String bounded(String value){if(value==null)return "";return value.length()>2048?value.substring(0,2048):value;}
    private void enqueue(ThrowingTask task){
        if(stopping||!busy.compareAndSet(false,true))return;
        long ticket=operationEpoch.incrementAndGet();
        operation=work.submit(()->{try{task.run();}catch(Exception error){if(operationEpoch.get()==ticket&&!stopping&&!Thread.currentThread().isInterrupted())failure(error);}finally{if(operationEpoch.get()==ticket)busy.set(false);}});
    }
    interface ThrowingTask{void run()throws Exception;}

    private void stopRuntime(){
        if(stopping)return;
        stopping=true;revoke();ready=false;operationEpoch.incrementAndGet();
        Future<?> task=operation;if(task!=null)task.cancel(true);
        new Thread(()->{
            closeInput();
            closeBridge();stopChild();hostToken=null;phoneToken=null;
            busy.set(false);state("runtime_stopped");stopping=false;
            new Handler(Looper.getMainLooper()).post(()->{stopForeground(true);stopSelf();});
        },"pideck-runtime-stop").start();
    }
    private void closeInput(){
        HttpURLConnection active=download;if(active!=null)active.disconnect();
        InputStream input=activeInput;if(input!=null)try{input.close();}catch(IOException ignored){}
    }
    private void stopChild(){RuntimeProcess owned;synchronized(lifecycle){owned=child;child=null;ready=false;}if(owned!=null)owned.stop();}
    private void closeBridge(){PhoneBridge old;synchronized(lifecycle){old=bridge;bridge=null;}if(old!=null)old.close();}
    private void registerChild(RuntimeProcess owned)throws Exception{
        synchronized(lifecycle){
            if(stopping||Thread.currentThread().isInterrupted()){owned.stop();throw new InterruptedIOException("Runtime operation cancelled");}
            child=owned;
        }
    }
    private void finishChild(RuntimeProcess owned,String message){
        PhoneBridge old;
        synchronized(lifecycle){
            if(child!=owned)return;
            child=null;ready=false;enabled=false;old=bridge;bridge=null;
            failure(new IOException(message));
        }
        RuntimeAccessibilityService.invalidateControl();if(old!=null)old.close();owned.stop();
    }
    private void checkCancelled()throws InterruptedIOException{
        if(stopping||Thread.currentThread().isInterrupted())throw new InterruptedIOException("Runtime operation cancelled");
    }

    private JSONObject manifest(InputStream input)throws Exception{
        JSONObject value=new JSONObject(new String(readBounded(input,65536),StandardCharsets.UTF_8));
        if(value.getInt("version")!=1||value.getString("release").trim().isEmpty()
            ||!value.getString("sha256").matches("(?i)[0-9a-f]{64}")||value.getLong("size")<=0||value.getLong("size")>MAX_DOWNLOAD)
            throw new IOException("Invalid runtime manifest");
        URI uri=URI.create(value.getString("url"));
        if(!"https".equalsIgnoreCase(uri.getScheme())||uri.getHost()==null||uri.getUserInfo()!=null)
            throw new IOException("Runtime download must use HTTPS");
        return value;
    }
    private boolean integrated(){return getPackageManager().getLaunchIntentForPackage(getPackageName())!=null && !getPackageName().endsWith(".runtime");}
    private List<URL> downloadURLs(JSONObject source,String canonical,boolean archive)throws Exception{
        List<URL> urls=new ArrayList<>();
        org.json.JSONArray mirrors=source==null?null:source.optJSONArray("mirrors");
        if(mirrors!=null){
            if(mirrors.length()>3)throw new IOException("Too many runtime mirrors");
            String name=new URL(canonical).getPath();name=name.substring(name.lastIndexOf('/')+1);
            for(int i=0;i<mirrors.length();i++){
                URL endpoint=new URL(mirrors.getString(i));
                urls.add(archive?new URL(endpoint,name):endpoint);
            }
        }
        urls.add(new URL(canonical));
        return urls;
    }
    private JSONObject bundledManifest(JSONObject source)throws Exception{
        if(source==null){try(InputStream input=getAssets().open("runtime.json")){return manifest(input);}}
        Exception failure=null;
        for(URL url:downloadURLs(source,source.getString("url"),false)){
            try{
                HttpURLConnection connection=openDownload(url);
                long declared=connection.getContentLengthLong();
                if(declared>65536)throw new IOException("Runtime manifest exceeds limit");
                try(InputStream input=connection.getInputStream()){activeInput=input;return manifest(input);}
            }catch(Exception error){checkCancelled();failure=error;}
            finally{finishDownload();}
        }
        throw failure;
    }
    private void finishDownload(){
        activeInput=null;
        HttpURLConnection active=download;download=null;if(active!=null)active.disconnect();
    }
    private void copyArchive(InputStream source,File archive,JSONObject expected)throws Exception{
        activeInput=source;
        long expectedSize=expected.getLong("size");
        MessageDigest digest=MessageDigest.getInstance("SHA-256");long total=0;
        try(InputStream input=source;FileOutputStream file=new FileOutputStream(archive);BufferedOutputStream output=new BufferedOutputStream(file)){
            byte[] buffer=new byte[65536];int count;
            while((count=input.read(buffer))!=-1){checkCancelled();total+=count;if(total>expectedSize)throw new IOException("Runtime download exceeds limit");digest.update(buffer,0,count);output.write(buffer,0,count);status=RuntimeText.get(this, "runtime_download_progress",(int)(total*100/expectedSize));}
            output.flush();file.getFD().sync();
        }
        if(total!=expectedSize||!hex(digest.digest()).equalsIgnoreCase(expected.getString("sha256")))throw new IOException("Runtime integrity check failed");
    }
    private void downloadArchive(JSONObject source,JSONObject expected,File archive)throws Exception{
        IOException failure=null;
        for(URL url:downloadURLs(source,expected.getString("url"),true)){
            try{
                HttpURLConnection connection=openDownload(url);
                long declared=connection.getContentLengthLong();
                if(declared>=0&&declared!=expected.getLong("size"))throw new IOException("Runtime download size mismatch");
                copyArchive(connection.getInputStream(),archive,expected);
                return;
            }catch(IOException error){checkCancelled();failure=error;}
            finally{finishDownload();}
        }
        throw failure;
    }
    private HttpURLConnection openDownload(URL first)throws Exception{
        URL url=first;
        for(int redirects=0;redirects<=5;redirects++){
            checkCancelled();
            if(!"https".equalsIgnoreCase(url.getProtocol())||url.getUserInfo()!=null)throw new IOException("Unsafe download redirect");
            HttpURLConnection connection=(HttpURLConnection)url.openConnection();download=connection;
            connection.setInstanceFollowRedirects(false);connection.setConnectTimeout(15000);connection.setReadTimeout(20000);
            int code=connection.getResponseCode();
            if(code==200)return connection;
            if(code==301||code==302||code==303||code==307||code==308){String location=connection.getHeaderField("Location");connection.disconnect();if(location==null)throw new IOException("Missing download redirect");url=new URL(url,location);continue;}
            connection.disconnect();throw new IOException("Runtime download returned HTTP "+code);
        }
        throw new IOException("Too many download redirects");
    }
    private void installRuntime(Uri imported)throws Exception{
        revoke();closeBridge();stopChild();state("runtime_working");
        JSONObject source=null;
        if(integrated())try(InputStream input=getAssets().open("pideck-runtime/runtime-source.json")){
            source=new JSONObject(new String(readBounded(input,65536),StandardCharsets.UTF_8));
        }
        JSONObject expected=bundledManifest(source);
        File archive=new File(getFilesDir(),".runtime-download.tmp");
        File staging=new File(getFilesDir(),".runtime-staging-"+UUID.randomUUID());
        try{
            if(imported==null){
                downloadArchive(source,expected,archive);
            }else{
                if(!"content".equals(imported.getScheme()))throw new IOException("Select the ZIP through the document picker");
                InputStream input=getContentResolver().openInputStream(imported);
                if(input==null)throw new IOException("Cannot open runtime archive");
                copyArchive(input,archive,expected);
            }
            checkCancelled();RuntimeArchive.extract(archive,staging);checkCancelled();
            atomicWrite(new File(staging,"installed.json"),expected.toString().getBytes(StandardCharsets.UTF_8));
            replaceRuntime(staging);installed=true;state("runtime_installed");
        }finally{
            activeInput=null;
            HttpURLConnection active=download;download=null;if(active!=null)active.disconnect();
            Files.deleteIfExists(archive.toPath());removeTree(staging.toPath());
        }
    }
    private void recoverRuntime()throws IOException{
        File live=new File(getFilesDir(),"runtime"),previous=new File(getFilesDir(),".runtime-previous");
        if(!live.exists()&&previous.exists())Files.move(previous.toPath(),live.toPath(),StandardCopyOption.ATOMIC_MOVE);
    }
    private void replaceRuntime(File staging)throws Exception{
        recoverRuntime();File live=new File(getFilesDir(),"runtime"),previous=new File(getFilesDir(),".runtime-previous");
        if(previous.exists())removeTree(previous.toPath());
        boolean old=live.exists();if(old)Files.move(live.toPath(),previous.toPath(),StandardCopyOption.ATOMIC_MOVE);
        try{Files.move(staging.toPath(),live.toPath(),StandardCopyOption.ATOMIC_MOVE);}
        catch(Exception error){if(old)Files.move(previous.toPath(),live.toPath(),StandardCopyOption.ATOMIC_MOVE);throw error;}
        if(old)removeTree(previous.toPath());
    }

    private void startHost()throws Exception{
        if(ready || (child!=null && child.alive()))return;
        if(getApplicationInfo().targetSdkVersion>28)throw new IOException("The local runtime requires the PiDeck local APK (Android target 28)");
        checkCancelled();recoverRuntime();state("runtime_working");
        if(!Arrays.asList(Build.SUPPORTED_ABIS).contains("arm64-v8a"))throw new IOException("This runtime requires an ARM64 Android device");
        File runtime=new File(getFilesDir(),"runtime"),installed=new File(runtime,"installed.json");
        if(!installed.isFile())throw new IOException(RuntimeText.get(this, "runtime_not_ready"));
        JSONObject version;try(InputStream input=new FileInputStream(installed)){version=manifest(input);}
        updateDNS(runtime);
        File marker=new File(getFilesDir(),".runtime-install-complete");
        String wanted=version.getString("sha256"),actual=marker.isFile()?new String(Files.readAllBytes(marker.toPath()),StandardCharsets.US_ASCII).trim():"";
        if(!wanted.equalsIgnoreCase(actual)){
            RuntimeProcess installer=launch(runtime,true);registerChild(installer);
            int result=installer.waitFor();synchronized(lifecycle){if(child==installer)child=null;}
            checkCancelled();if(result!=0)throw new IOException("Runtime setup failed: "+installer.diagnostic());
            atomicWrite(marker,wanted.getBytes(StandardCharsets.US_ASCII));
        }
        checkCancelled();hostToken=newToken();phoneToken=newToken();closeBridge();
        PhoneBridge fresh=new PhoneBridge(phoneToken);
        synchronized(lifecycle){checkCancelled();fresh.start();bridge=fresh;}
        RuntimeProcess owned;
        try{owned=launch(runtime,false);}catch(Exception error){closeBridge();throw error;}
        registerChild(owned);ready=false;long started=System.nanoTime();String token=hostToken;
        final ScheduledFuture<?>[] probe=new ScheduledFuture<?>[1];
        probe[0]=health.scheduleWithFixedDelay(()->{
            if(child!=owned||stopping){if(probe[0]!=null)probe[0].cancel(false);return;}
            boolean responding=ping(token);
            synchronized(lifecycle){
                if(child!=owned||stopping)return;
                if(responding){ready=true;state("runtime_running");if(probe[0]!=null)probe[0].cancel(false);}
            }
            if(!responding&&System.nanoTime()-started>TimeUnit.SECONDS.toNanos(30)){finishChild(owned,"Local host did not become ready: "+owned.diagnostic());if(probe[0]!=null)probe[0].cancel(false);}
        },0,500,TimeUnit.MILLISECONDS);
        Thread monitor=new Thread(()->{
            try{int result=owned.waitFor();finishChild(owned,"Local host exited ("+result+"): "+owned.diagnostic());}
            catch(InterruptedException interrupted){Thread.currentThread().interrupt();}
        },"pideck-runtime-monitor");monitor.setDaemon(true);monitor.start();
    }
    private RuntimeProcess launch(File runtime,boolean installer)throws Exception{
        File data=new File(getFilesDir(),"data"),workspace=new File(getFilesDir(),"workspace"),tmp=new File(getFilesDir(),"proot-tmp");
        for(File directory:new File[]{data,new File(data,"agent"),workspace,tmp})Files.createDirectories(directory.toPath());
        List<String> command=new ArrayList<>();Collections.addAll(command,new File(runtime,"bin/proot").getAbsolutePath(),"-0","-r",new File(runtime,"rootfs").getAbsolutePath(),"-b","/dev","-b","/proc","-b","/sys","-b",data+":/home/pideck/.local/share/pideck","-b",workspace+":/home/pideck/workspace","-w","/home/pideck/workspace");
        if(installer)Collections.addAll(command,"/bin/bash","/opt/pideck/install.sh");
        else Collections.addAll(command,"/opt/pideck/pideck-mobile-host","--listen","127.0.0.1:18789","--data","/home/pideck/.local/share/pideck","--workspace","/home/pideck/workspace","--phone-extension","/opt/pideck/phone.mjs");
        Map<String,String> env=new HashMap<>();env.put("HOME","/home/pideck");env.put("LANG","C.UTF-8");env.put("TMPDIR","/tmp");env.put("PROOT_TMP_DIR",tmp.getAbsolutePath());env.put("PROOT_NO_SECCOMP","1");env.put("LD_LIBRARY_PATH",new File(runtime,"lib").getAbsolutePath());
        File loader=new File(runtime,"libexec/proot/loader");if(loader.isFile())env.put("PROOT_LOADER",loader.getAbsolutePath());
        env.put("PATH","/opt/pideck/node/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin");env.put("npm_config_prefix","/opt/pideck/node");env.put("PI_CODING_AGENT_DIR","/home/pideck/.local/share/pideck/agent");
        if(!installer){env.put("PIDECK_MOBILE_TOKEN",hostToken);env.put("PIDECK_PHONE_URL","http://127.0.0.1:18790");env.put("PIDECK_PHONE_TOKEN",phoneToken);}
        return RuntimeProcess.start(command,env,getFilesDir());
    }
    private void updateDNS(File runtime)throws Exception{
        ConnectivityManager manager=(ConnectivityManager)getSystemService(CONNECTIVITY_SERVICE);
        LinkProperties link=manager.getLinkProperties(manager.getActiveNetwork());
        if(link==null||link.getDnsServers().isEmpty())throw new IOException("Connect to a network with DNS before starting the runtime");
        StringBuilder resolver=new StringBuilder();for(InetAddress address:link.getDnsServers())resolver.append("nameserver ").append(address.getHostAddress()).append('\n');
        File file=new File(runtime,"rootfs/etc/resolv.conf");Files.deleteIfExists(file.toPath());atomicWrite(file,resolver.toString().getBytes(StandardCharsets.US_ASCII));
    }
    private boolean ping(String token){
        try(Socket socket=new Socket()){
            socket.connect(new InetSocketAddress("127.0.0.1",18789),300);socket.setSoTimeout(300);
            socket.getOutputStream().write(("GET /api/ping HTTP/1.1\r\nHost: 127.0.0.1:18789\r\nAuthorization: Bearer "+token+"\r\nConnection: close\r\n\r\n").getBytes(StandardCharsets.US_ASCII));
            BufferedReader input=new BufferedReader(new InputStreamReader(socket.getInputStream(),StandardCharsets.US_ASCII));String line=input.readLine();return line!=null&&line.startsWith("HTTP/1.1 200 ");
        }catch(IOException unavailable){return false;}
    }
    private String connectionUri(){return Uri.parse("pideck-v2://runtime").buildUpon().appendQueryParameter("address","http://127.0.0.1:18789").appendQueryParameter("token",hostToken).build().toString();}
    private static String newToken(){byte[] bytes=new byte[32];new SecureRandom().nextBytes(bytes);return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);}
    private static String hex(byte[] data){StringBuilder out=new StringBuilder();for(byte b:data)out.append(String.format(Locale.ROOT,"%02x",b&255));return out.toString();}
    private static byte[] readBounded(InputStream input,int limit)throws IOException{
        ByteArrayOutputStream output=new ByteArrayOutputStream();byte[] buffer=new byte[4096];int n;while((n=input.read(buffer))!=-1){if(output.size()+n>limit)throw new IOException("Input exceeds size limit");output.write(buffer,0,n);}return output.toByteArray();
    }
    static void atomicWrite(File file,byte[] data)throws Exception{
        File temp=new File(file.getParentFile(),"."+file.getName()+"-"+UUID.randomUUID()+".tmp");
        try{try(FileOutputStream output=new FileOutputStream(temp)){output.write(data);output.getFD().sync();}Files.move(temp.toPath(),file.toPath(),StandardCopyOption.REPLACE_EXISTING,StandardCopyOption.ATOMIC_MOVE);}finally{Files.deleteIfExists(temp.toPath());}
    }
    private static void removeTree(Path root)throws IOException{
        if(!Files.exists(root,LinkOption.NOFOLLOW_LINKS))return;
        Files.walkFileTree(root,new SimpleFileVisitor<Path>(){
            @Override public FileVisitResult visitFile(Path file,java.nio.file.attribute.BasicFileAttributes attrs)throws IOException{Files.delete(file);return FileVisitResult.CONTINUE;}
            @Override public FileVisitResult postVisitDirectory(Path dir,IOException error)throws IOException{if(error!=null)throw error;Files.delete(dir);return FileVisitResult.CONTINUE;}
        });
    }
    private void createChannel(){getSystemService(NotificationManager.class).createNotificationChannel(new NotificationChannel("pideck-runtime",RuntimeText.get(this, "notification_channel"),NotificationManager.IMPORTANCE_LOW));}
    private Notification notification(){
        PendingIntent stop=PendingIntent.getService(this,1,new Intent(this,RuntimeService.class).setAction(ACTION_STOP),PendingIntent.FLAG_UPDATE_CURRENT|PendingIntent.FLAG_IMMUTABLE);
        Intent launch=getPackageManager().getLaunchIntentForPackage(getPackageName());
        if(launch==null)launch=new Intent(Intent.ACTION_MAIN).setPackage(getPackageName());
        PendingIntent open=PendingIntent.getActivity(this,2,launch,PendingIntent.FLAG_UPDATE_CURRENT|PendingIntent.FLAG_IMMUTABLE);
        return new Notification.Builder(this,"pideck-runtime").setSmallIcon(android.R.drawable.stat_sys_download_done).setContentTitle(RuntimeText.get(this, "app_name")).setContentText(RuntimeText.get(this, "notification_running")).setContentIntent(open).setOngoing(true).addAction(new Notification.Action.Builder(null,RuntimeText.get(this, "notification_stop"),stop).build()).build();
    }
}
