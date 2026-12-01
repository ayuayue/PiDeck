package dev.nsgo.pideckv2.runtime;

import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.ServiceConnection;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.view.View;
import org.json.JSONObject;

// NSGo reflects the setter and listener; no app process, credentials or lifecycle
// management crosses into the HTTP-only Go client.
public final class RuntimeControlView extends View {
    public interface OnRuntimeListener { void onRuntime(String state); }
    private final Handler main=new Handler(Looper.getMainLooper());
    private RuntimeService.LocalBinder runtime;
    private OnRuntimeListener listener;
    private boolean bound,attached;
    private long lastRequest;
    private String lastState="",error="",pending="";
    private final ServiceConnection connection=new ServiceConnection(){
        @Override public void onServiceConnected(ComponentName name,IBinder binder){runtime=(RuntimeService.LocalBinder)binder;if(!pending.isEmpty()){String request=pending;pending="";setRequest(request);}publish();}
        @Override public void onServiceDisconnected(ComponentName name){runtime=null;publish();}
    };
    private final Runnable refresh=new Runnable(){
        @Override public void run(){if(!attached)return;publish();main.postDelayed(this,500);}
    };
    public RuntimeControlView(Context context){super(context);}
    public void setOnRuntimeListener(OnRuntimeListener value){listener=value;lastState="";publish();}
    @Override protected void onAttachedToWindow(){
        super.onAttachedToWindow();attached=true;
        try{bound=getContext().bindService(new Intent(getContext(),RuntimeService.class),connection,Context.BIND_AUTO_CREATE);
            if(!bound)error="Local runtime service is unavailable in this APK";
        }catch(RuntimeException failure){error=failure.getMessage();}
        main.post(refresh);
    }
    @Override protected void onDetachedFromWindow(){
        attached=false;main.removeCallbacks(refresh);
        if(bound){getContext().unbindService(connection);bound=false;}
        runtime=null;super.onDetachedFromWindow();
    }
    public void setRequest(String raw){
        if(raw==null||raw.isEmpty())return;
        try{
            JSONObject request=new JSONObject(raw);long id=request.getLong("id");
            if(id<=lastRequest)return;
            if(runtime==null){pending=raw;return;}
            lastRequest=id;
            String action=request.getString("action");
            if(action.equals("import_auth")||action.equals("import_models")){
                runtime.importConfiguration(action.equals("import_auth")?"auth.json":"models.json",request.getString("content"));
            }else{
                String command;
                switch(action){
                    case "install": command=RuntimeService.ACTION_INSTALL;break;
                    case "start": command=RuntimeService.ACTION_START;break;
                    case "stop": command=RuntimeService.ACTION_STOP;break;
                    case "update": command=RuntimeService.ACTION_UPDATE;break;
                    default: throw new IllegalArgumentException("Unsupported local runtime action");
                }
                getContext().startForegroundService(new Intent(getContext(),RuntimeService.class).setAction(command));
            }
            error="";
        }catch(Exception failure){error=failure.getMessage();}
        publish();
    }
    private void publish(){
        if(listener==null)return;
        try{
            JSONObject state=new JSONObject();state.put("available",bound&&runtime!=null);
            state.put("installed",runtime!=null&&runtime.isInstalled());
            state.put("busy",runtime!=null&&runtime.isBusy());
            state.put("ready",runtime!=null&&runtime.isHostStarted());
            state.put("requestId",lastRequest);
            state.put("status",runtime==null?"":runtime.getStatusText());state.put("error",error);
            state.put("diagnostic",runtime==null?"":runtime.getDiagnostic());
            state.put("connection",runtime==null?"":runtime.getConnectionUri());
            String json=state.toString();if(!json.equals(lastState)){lastState=json;listener.onRuntime(json);}
        }catch(Exception failure){android.util.Log.w("PiDeck","Cannot publish local runtime state");}
    }
}
