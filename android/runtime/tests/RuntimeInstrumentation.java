package dev.nsgo.pideckv2.runtime.tests;

import android.app.*;
import android.content.*;
import android.os.*;
import android.view.View;
import org.json.*;
import java.io.*;
import java.lang.reflect.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.function.BooleanSupplier;
import java.util.zip.*;

/** Runs only in the dedicated disposable emulator; no model account or personal files. */
public final class RuntimeInstrumentation extends Instrumentation {
    private Context app;
    private File scratch;
    private int passed;
    private Class<?> type(String name) throws Exception {
        return app.getClassLoader().loadClass("dev.nsgo.pideckv2.runtime." + name);
    }
    private Object call(Class<?> owner, Object receiver, String name, Class<?>[] args, Object... values) throws Exception {
        Method method = owner.getDeclaredMethod(name, args);
        method.setAccessible(true);
        try { return method.invoke(receiver, values); }
        catch (InvocationTargetException error) {
            Throwable cause=error.getCause();
            if(cause instanceof Exception)throw (Exception)cause;
            throw new RuntimeException(cause);
        }
    }
    private void check(boolean condition,String message) { if(!condition)throw new AssertionError(message); }
    private void pass(String label) { passed++;Bundle out=new Bundle();out.putString("stream","PASS "+label+"\n");sendStatus(0,out); }
    @Override public void onCreate(Bundle args) { super.onCreate(args);start(); }
    @Override public void onStart() {
        Bundle result=new Bundle();
        int resultCode=Activity.RESULT_OK;
        try {
            app=getTargetContext();scratch=new File(app.getCacheDir(),"runtime-tests-"+UUID.randomUUID());
            Files.createDirectories(scratch.toPath());
            check(app.getApplicationInfo().targetSdkVersion==28,"companion target SDK changed");pass("target-sdk-28");
            processTests();archiveTests();bridgeTests();requestCancellationTest();serviceTest();feedbackTest();
            result.putString("stream","PIDECK_RUNTIME_TESTS_PASSED="+passed+"\n");
        } catch(Throwable error) {
            StringWriter text=new StringWriter();error.printStackTrace(new PrintWriter(text));
            result.putString("stream",text.toString());resultCode=Activity.RESULT_CANCELED;
        } finally {
            if(scratch!=null)try{Files.walkFileTree(scratch.toPath(),new SimpleFileVisitor<Path>(){
                @Override public FileVisitResult visitFile(Path path,java.nio.file.attribute.BasicFileAttributes a)throws IOException{Files.delete(path);return FileVisitResult.CONTINUE;}
                @Override public FileVisitResult postVisitDirectory(Path path,IOException e)throws IOException{Files.delete(path);return FileVisitResult.CONTINUE;}
            });}catch(IOException ignored){}
        }
        finish(resultCode,result);
    }
    private Object launch(List<String> command)throws Exception {
        return call(type("RuntimeProcess"),null,"start",new Class<?>[]{List.class,Map.class,File.class},command,Collections.<String,String>emptyMap(),scratch);
    }
    private void stop(Object process)throws Exception { call(type("RuntimeProcess"),process,"stop",new Class<?>[0]); }
    private boolean alive(Object process)throws Exception { return (Boolean)call(type("RuntimeProcess"),process,"alive",new Class<?>[0]); }
    private String diagnostic(Object process)throws Exception {return (String)call(type("RuntimeProcess"),process,"diagnostic",new Class<?>[0]);}
    private void until(BooleanSupplier condition)throws Exception {
        CountDownLatch done=new CountDownLatch(1);ScheduledExecutorService timer=Executors.newSingleThreadScheduledExecutor();
        try {timer.scheduleWithFixedDelay(()->{if(condition.getAsBoolean())done.countDown();},0,20,TimeUnit.MILLISECONDS);check(done.await(4,TimeUnit.SECONDS),"condition timed out");}
        finally {timer.shutdownNow();}
    }
    private void processTests()throws Exception {
        File executable=new File(scratch,"toybox");
        Files.copy(Paths.get("/system/bin/toybox"),executable.toPath());
        check(executable.setExecutable(true,true),"cannot mark downloaded tool executable");
        Object owned=launch(Arrays.asList(executable.getAbsolutePath(),"sleep","60"));
        try {
            Field identityField=type("RuntimeProcess").getDeclaredField("identity");identityField.setAccessible(true);
            Object identity=identityField.get(owned);Field pidField=identity.getClass().getDeclaredField("pid");pidField.setAccessible(true);
            long pid=pidField.getLong(identity);
            until(()->{try{return Files.isSameFile(Paths.get("/proc/"+pid+"/exe"),executable.toPath());}catch(IOException denied){return false;}});
            check(alive(owned),"downloaded private-directory executable did not start");
        } finally {stop(owned);}
        check(!alive(owned),"owned executable survived stop");pass("private-directory-execution-and-stop");
        Object tree=launch(Arrays.asList("/system/bin/sh","-c","/system/bin/sleep 60 & printf 'child-ready %s\\n' \"$!\"; wait"));
        try {
            until(()->{try{return diagnostic(tree).contains("child-ready ");}catch(Exception e){return false;}});
            String child=diagnostic(tree).split("child-ready ",2)[1].trim().split("\\s+")[0];
            Thread.currentThread().interrupt();stop(tree);
            check(Thread.interrupted(),"stop did not restore the cancellation flag");
            check(!alive(tree),"runtime wrapper survived stop");
            until(()->!Files.exists(Paths.get("/proc/"+child)));
        } finally {Thread.interrupted();stop(tree);}
        pass("process-descendants-and-cancelled-stop");
    }
    private File archive(String name,String unsafe)throws Exception {
        File zip=new File(scratch,name);Map<String,byte[]> files=new LinkedHashMap<>();
        if(unsafe!=null)files.put(unsafe,new byte[]{1});
        else {
            for(String path:new String[]{"bin/proot","rootfs/usr/bin/bash","rootfs/opt/pideck/install.sh","rootfs/opt/pideck/pideck-mobile-host","rootfs/opt/pideck/node/bin/node","rootfs/opt/pideck/phone.mjs","licenses/NOTICE","share/LICENSES/GPL-2.0.txt"})files.put(path,new byte[]{1});
            JSONObject links=new JSONObject();links.put("version",1);
            JSONArray symlinks=new JSONArray();symlinks.put(new JSONObject().put("path","rootfs/bin").put("target","usr/bin"));
            symlinks.put(new JSONObject().put("path","share/doc/proot/copyright").put("target","../../LICENSES/GPL-2.0.txt"));links.put("symlinks",symlinks);
            links.put("executables",new JSONArray(Arrays.asList("bin/proot","rootfs/usr/bin/bash","rootfs/opt/pideck/pideck-mobile-host","rootfs/opt/pideck/node/bin/node")));
            files.put("runtime-links.json",links.toString().getBytes(StandardCharsets.UTF_8));
        }
        try(ZipOutputStream out=new ZipOutputStream(new FileOutputStream(zip))){for(Map.Entry<String,byte[]> file:files.entrySet()){out.putNextEntry(new ZipEntry(file.getKey()));out.write(file.getValue());out.closeEntry();}}
        return zip;
    }
    private void extract(File zip,File dir)throws Exception {call(type("RuntimeArchive"),null,"extract",new Class<?>[]{File.class,File.class},zip,dir);}
    private void archiveTests()throws Exception {
        File root=new File(scratch,"guest");extract(archive("guest.zip",null),root);
        check(Files.isSymbolicLink(new File(root,"rootfs/bin").toPath()),"Ubuntu usr-merge link was lost");
        check(new File(root,"rootfs/usr/bin/bash").canExecute(),"shell executable mode was lost");
        check(new File(root,"licenses/NOTICE").isFile(),"license file was rejected");
        check(new File(root,"share/doc/proot/copyright").isFile(),"Termux license link was rejected");pass("native-safe-extraction-and-usr-merge");
        boolean rejected=false;try{extract(archive("escape.zip","../escaped"),new File(scratch,"bad"));}catch(SecurityException expected){rejected=true;}
        check(rejected&&!new File(scratch,"escaped").exists(),"archive escaped staging");pass("native-archive-traversal-rejection");
    }
    private String request(String token,String headers)throws Exception {
        try(Socket socket=new Socket("127.0.0.1",18790)){
            socket.setSoTimeout(3000);String body="{\"action\":\"screen\"}";
            socket.getOutputStream().write(("POST /phone HTTP/1.1\r\nHost: 127.0.0.1:18790\r\nAuthorization: Bearer "+token+"\r\nContent-Type: application/json\r\nContent-Length: "+body.length()+"\r\n"+headers+"\r\n"+body).getBytes(StandardCharsets.US_ASCII));
            ByteArrayOutputStream output=new ByteArrayOutputStream();byte[] bytes=new byte[1024];int n;
            while((n=socket.getInputStream().read(bytes))!=-1)output.write(bytes,0,n);
            return output.toString("UTF-8");
        }
    }
    private void bridgeTests()throws Exception {
        Class<?> owner=type("PhoneBridge");Constructor<?> constructor=owner.getDeclaredConstructor(String.class);constructor.setAccessible(true);
        String token=UUID.randomUUID().toString();Object bridge=constructor.newInstance(token);
        call(owner,bridge,"start",new Class<?>[0]);
        try {
            check(request("wrong","").contains("401 Error"),"missing authentication rejection");
            check(request(token,"Origin: https://example.invalid\r\n").contains("403 Error"),"browser origin accepted");
            String disabled=request(token,"");check(disabled.contains("403 Error")&&disabled.contains("phone_control_disabled"),"disabled control did not return an HTTP error body");
        }finally{call(owner,bridge,"close",new Class<?>[0]);}
        pass("phone-auth-origin-and-disabled-control");
    }
    private void requestCancellationTest()throws Exception {
        Class<?> owner=type("PhoneBridge$PendingRequest");
        Constructor<?> constructor=owner.getDeclaredConstructor(Thread.class);constructor.setAccessible(true);
        Object completed=constructor.newInstance(Thread.currentThread());
        call(owner,completed,"finish",new Class<?>[0]);call(owner,completed,"cancel",new Class<?>[0]);
        check(!Thread.interrupted(),"old request interrupted its reused worker");
        Object pending=constructor.newInstance(Thread.currentThread());
        call(owner,pending,"cancel",new Class<?>[0]);
        check(Thread.interrupted(),"request disconnect did not interrupt pending work");
        Field canceled=owner.getDeclaredField("canceled");canceled.setAccessible(true);
        check(((java.util.concurrent.atomic.AtomicBoolean)canceled.get(pending)).get(),"request cancellation was not retained for the main-thread guard");
        pass("phone-request-cancel-ownership");
    }
    private void feedbackTest() throws Exception {
        Class<?> owner = type("MainActivity");
        Activity activity = startActivitySync(new Intent().setClassName(app, owner.getName()).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        try {
            until(() -> {
                try {
                    Field field = owner.getDeclaredField("runtime");
                    field.setAccessible(true);
                    return field.get(activity) != null;
                } catch (Exception error) { return false; }
            });
            runOnMainSync(() -> {
                try {
                    Field feedbackField = owner.getDeclaredField("status");
                    Field serviceField = owner.getDeclaredField("serviceStatus");
                    Field refreshField = owner.getDeclaredField("refresh");
                    feedbackField.setAccessible(true); serviceField.setAccessible(true); refreshField.setAccessible(true);
                    android.widget.TextView feedback = (android.widget.TextView) feedbackField.get(activity);
                    android.widget.TextView service = (android.widget.TextView) serviceField.get(activity);
                    check(feedback != service, "service and operation feedback share a view");
                    call(owner, activity, "copyConnection", new Class<?>[0]);
                    String message = feedback.getText().toString();
                    check(!message.isEmpty(), "copy operation has no feedback");
                    ((Runnable) refreshField.get(activity)).run();
                    ((Runnable) refreshField.get(activity)).run();
                    check(message.equals(feedback.getText().toString()), "service refresh replaced operation feedback");
                    check(!service.getText().toString().isEmpty(), "service status stopped updating");
                    check(feedback.getAccessibilityLiveRegion() == View.ACCESSIBILITY_LIVE_REGION_POLITE,
                            "operation feedback is not announced");
                } catch (Exception error) { throw new RuntimeException(error); }
            });
            pass("runtime-service-and-operation-feedback");
        } finally { runOnMainSync(activity::finish); }
    }

    private void serviceTest()throws Exception {
        CountDownLatch latch=new CountDownLatch(1);final IBinder[] binder=new IBinder[1];
        ServiceConnection connection=new ServiceConnection(){public void onServiceConnected(ComponentName n,IBinder b){binder[0]=b;latch.countDown();}public void onServiceDisconnected(ComponentName n){}};
        Intent intent=new Intent().setClassName(app,"dev.nsgo.pideckv2.runtime.RuntimeService");
        check(app.bindService(intent,connection,Context.BIND_AUTO_CREATE),"cannot bind runtime service");
        try {
            check(latch.await(3,TimeUnit.SECONDS),"runtime service binding timed out");Object local=binder[0];
            check(Boolean.FALSE.equals(local.getClass().getMethod("isHostStarted").invoke(local)),"binding silently started the runtime");
            local.getClass().getMethod("setPhoneControlEnabled",boolean.class).invoke(local,true);
            check(Boolean.FALSE.equals(local.getClass().getMethod("isPhoneControlEnabled").invoke(local)),"control enabled without runtime/accessibility permission");
        }finally{app.unbindService(connection);}
        pass("no-autostart-and-explicit-control-gate");
    }
}
