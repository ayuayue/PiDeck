/** Windows, run from the repository root, one explicit mode at a time:
 *   node mobile-capacitor/e2e-native/pair-chat.mjs --quick-tunnel
 *     Uses a disposable read-only AVD with an image camera; never attaches to an existing device.
 *   node mobile-capacitor/e2e-native/pair-chat.mjs --external-relay
 *     Host-side loopback contract test for a fixed domain; no AVD, tunnel or public listener.
 * No mocked WebView routes, storage, QR callback or TLS. The runtime and approval are deterministic fixtures.
 */
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import QRCode from 'qrcode';
import sharp from 'sharp';
import { _android } from 'playwright';
import { loadTsCommonJs } from '../../tests/helpers/loadTsCommonJs.mjs';

if (process.argv.includes('--external-relay')) {
  try {
    const { ExternalRelayArgumentError, parseExternalRelayMode, runExternalRelayAcceptance } = await import('./external-relay.mjs');
    let mode;
    try {
      mode = parseExternalRelayMode(process.argv.slice(2), process.env);
    } catch (error) {
      if (!(error instanceof ExternalRelayArgumentError)) throw error;
      console.error('ERROR', error.message);
      process.exit(2);
    }
    const result = await runExternalRelayAcceptance({ origin: mode.origin, port: mode.port });
    console.log('Evidence:', result.dir);
    process.exit(result.ok ? 0 : 1);
  } catch (error) {
    console.error('FAIL external relay acceptance:', error instanceof Error ? error.message : error);
    if (error && typeof error === 'object' && 'reportFile' in error) console.error('Report:', error.reportFile);
    process.exit(1);
  }
}
if (!process.argv.includes('--quick-tunnel')) throw Error('Explicit --quick-tunnel or --external-relay required; no transport is enabled implicitly');
const pkg = 'com.pideck.mobile', serial = 'emulator-5590';
const apk = resolve('mobile-capacitor/android/app/build/outputs/apk/debug/app-debug.apk');
const baseline = resolve('.alma/mobile-delivery/PiDeck-Mobile-1.0.7-debug.apk');
const hash = createHash('sha256').update(readFileSync(apk)).digest('hex');
const adb = (...args) => execFileSync('adb', ['-s', serial, ...args], {encoding:'utf8', timeout:20000, windowsHide:true, stdio:['ignore','pipe','pipe']}).trim();
if (execFileSync('adb',['devices'],{encoding:'utf8'}).includes(serial)) throw Error('Reserved test device already in use');
const dir = mkdtempSync(resolve('.alma/chat-avd-'));
const tmp = join(dir, 'private'); mkdirSync(tmp);
const report = { apkSha256:hash, serial, started:new Date(), transport:'Quick Tunnel', runtime:'synthetic DSH + controlled approval; real WebServiceManager, MobilePairing, Android WebView and ML Kit', checks:[], http:{}, ok:false };
const save = () => writeFileSync(join(dir,'report.json'),JSON.stringify(report,null,2));
let stage = 'setup', avd, tunnel, manager, device, page, channel, pending, origin, approvalCount = 0, finish, pairedId;
const messages = [], received = [];
const cycles=Number(process.argv.find(arg=>arg.startsWith('--cycles='))?.slice(9)??1);
if(!Number.isInteger(cycles)||cycles<1||cycles>6)throw Error('Expected --cycles=1..6');
const rounds=report.rounds=[];
let current;
function mark(field){
  if(current && current[field]===undefined)current[field]=Date.now()-current.start;
}
function check(label, ok, detail={}) {
  stage = label; report.checks.push({label,ok:!!ok,...detail}); save();
  console.log(ok?'PASS':'FAIL', label, JSON.stringify(detail)); if (!ok) throw Error(label);
}
async function until(label, predicate, ms=20000) {
  stage=label; const due=Date.now()+ms;
  do { const value=await predicate(); if(value) return value; await sleep(300); } while(Date.now()<due);
  throw Error(label+' timeout');
}
function child(bin,args) {
  const proc=spawn(bin,args,{stdio:['ignore','pipe','pipe'],windowsHide:true});
  let tail=''; proc.on('error',e=>proc.failure=e.code);
  const read=b=>{ tail=(tail+b.toString()).slice(-5000); const url=tail.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com\b/); if(url) proc.url=url[0]; if(/ERROR\s*\|/.test(tail)) proc.problem=tail.split(/\r?\n/).filter(l=>l.includes('ERROR')).at(-1)?.slice(0,160); };
  proc.stderr.on('data',read); proc.stdout.on('data',read); return proc;
}
async function view() {
  return until('WebView',async()=>{
    try { device ??= (await _android.devices()).find(d=>d.serial()===serial);
      const v=device?.webViews().find(v=>v.pkg()===pkg); if(!v)return;
      const p=await v.page(); p.setDefaultTimeout(12000);
      if(await p.evaluate(()=>window.Capacitor?.isNativePlatform()===true)) return p;
    } catch { return false; }
  },45000);
}
const launch=()=>adb('shell','am','start','-W','-n',pkg+'/.MainActivity');
const snap=async name=>page.screenshot({path:join(dir,name+'.png'),animations:'disabled'});
const httpCount=key=>report.http[key]??0;
const text=async()=>page.locator('body').innerText();
const title='Sandbox chat';
async function selectSession(){
  stage='select sandbox chat';
  await page.locator('.mobile-sidebar-toggle:visible').first().click();
  const row=page.getByText(rounds.length ? title+' revision '+rounds.length : title,{exact:true}).filter({visible:true}).first();
  if(!await row.isVisible()) await page.getByText('Sandbox project',{exact:true}).filter({visible:true}).first().click();
  await row.click(); await page.locator('textarea:visible').first().waitFor();
}
async function send(n){
  stage='compose '+n;
  const input=page.locator('textarea:visible').first(); await input.click();
  await until('focus '+n,()=>input.evaluate(el=>document.activeElement===el));
  const prompt='mobile-check-'+n;
  adb('shell','input','text',prompt);
  await until('draft '+n,async()=>await input.inputValue()===prompt);
  const submit=page.locator('[data-testid^="web-composer-send"]:visible').first();
  if(n===1){
    await sleep(600);
    const bounds=await submit.evaluate(el=>({bottom:el.getBoundingClientRect().bottom,viewport:visualViewport.height+visualViewport.offsetTop}));
    const shown=/mInputShown=true|mIsInputViewShown=true/.test(adb('shell','dumpsys','input_method'));
    check('keyboard open, send visible',shown && bounds.bottom<=bounds.viewport+1,bounds);
  }
  await submit.click(); await until('dispatch '+n,()=>received.length>=n,35000);
  check('authenticated prompt '+n,received.length===n && received[n-1].message===prompt && received[n-1].device===pairedId);
  const partial='ack-'+n;
  await until('partial '+n,async()=>(await text()).includes(partial),30000);
  check('partial reply before final frame '+n,!(await text()).includes(partial+' complete') && !!finish);
  if(n===1)await snap('01-streaming');
  finish(); finish=undefined;
  await until('final '+n,async()=>(await text()).includes(partial+' complete'),30000);
  check('completed reply '+n,(await text()).split(partial+' complete').length===2);
  await sleep(800);
}
console.log('Evidence:',dir); save();
try {
  const {WebServiceManager}=loadTsCommonJs('src/main/web/WebServiceManager.ts',{globals:{fetch,Response,ReadableStream}});
  const {MobilePairing}=loadTsCommonJs('src/main/web/MobilePairing.ts');
  const pairing=new MobilePairing(join(tmp,'devices.json'),async()=>origin,async(name,signal)=>{
    approvalCount++; return new Promise(resolve=>{pending={name,resolve}; signal.addEventListener('abort',()=>resolve(false),{once:true});});
  });
  const session={id:'demo',projectId:'sandbox',title,source:'dsh',backend:'dsh',status:'idle',createdAt:Date.now(),updatedAt:Date.now()};
  const agentId='dsh:demo';
  manager=new WebServiceManager({mobilePairing:pairing,subscribePiEvents:()=>()=>{},subscribeAgentChannelEvents(cb){channel=cb;return ()=>{};},getSessionIdForAgent:()=>session.id,
    listProjects:()=>[{id:'sandbox',name:'Sandbox project',path:tmp}],listCatalogSessions:async()=>[session],listSessions:async()=>[session],
    listSessionRuntimes:()=>[{agentId,projectId:'sandbox',sessionId:'demo',runtimeGeneration:1,status:'idle'}],listPendingUiRequests:()=>[],listModels:async()=>[],listAgentProfiles:()=>[],listSessionSubagents:()=>[],listSessionTodo:()=>null,
    getSessionRuntimeState:async target=>({ok:true,value:{target,value:{status:'idle',isStreaming:false}}}),
    listSessionRuntimeCommands:async target=>({ok:true,value:{target,value:[]}}),
    readSessionMessagePage:async()=>({messages,total:messages.length,nextBefore:null}),readSessionMessages:async()=>({messages,total:messages.length,windowStart:0,truncated:false}),
    sendSessionPrompt:async({sessionId,message,requestId},device)=>{
      if(sessionId!=='demo'||!device||!/^mobile-check-\d+$/.test(message))return {accepted:false};
      const n=received.push({device,message,requestId}); mark('nextPromptMs');
      const emit=(text,done)=>channel(agentId,'agents:text-stream',{agentId,text,done,turnEnded:done});
      messages.push({id:requestId,agentId,role:'user',text:message,timestamp:Date.now()});
      finish=()=>{const text=`ack-${n} complete`; messages.push({id:`r${n}`,agentId,role:'assistant',text,timestamp:Date.now()});emit(text,false);emit(text,true);};
      emit(`ack-${n}`,false);return {accepted:true};
    }});
  // Only allow these synthetic, read-only catalog endpoints; never expose workspace files.
  const {WebWorkspaceRoutes}=loadTsCommonJs('src/main/web/WebWorkspaceRoutes.ts');
  const templates=async()=>({templates:[]});
  const workspace=new WebWorkspaceRoutes({listProjects:()=>[{id:'sandbox',name:'Sandbox project',path:tmp}],promptTemplates:{list:templates,listByProject:templates},assets:{listSkills:async()=>({skills:[],locations:[]})}});
  manager.workspaceRoutes={handle:async(u,q,r)=>q.method==='GET'&&['/api/skills','/api/prompt-templates'].includes(u.pathname)&&workspace.handle(u,q,r)};
  await pairing.selectChannel(true);
  const port=await manager.startMobileListener(0);
  check('isolated phone-only listener',manager.server.address().address==='127.0.0.1' && port!==8765 && port>0 && manager.mobileOnly,{port});
  manager.server.on('request',(req,res)=>{const u=new URL(req.url,'http://localhost');const key=req.method+' '+u.pathname+(u.searchParams.get('transport')==='poll'?' poll':'');res.on('finish',()=>{
    if(key==='OPTIONS /api/state'&&res.statusCode===204)mark('preflightMs');
    if(key==='GET /api/state'&&res.statusCode===200)mark('hostStateMs');
    if(/^\/api\/[a-zA-Z0-9/-]+$/.test(u.pathname)) {const k=key+' '+res.statusCode; report.http[k]=httpCount(k)+1;}
  });});
  const config=join(tmp,'empty.yml');writeFileSync(config,'no-autoupdate: true\n');
  tunnel=child('cloudflared',['tunnel','--config',config,'--no-autoupdate','--url',`http://127.0.0.1:${port}`]);
  origin=await until('new temporary HTTPS route',()=>{if(tunnel.exitCode!==null||tunnel.failure)throw Error('tunnel unavailable');return tunnel.url;},60000);
  let invite;
  const camera=join(tmp,'camera.jpg');
  // Seed the virtual camera before boot, then replace the image with a fresh QR immediately
  // before scanning (the invitation expires after 120s and emulator boot is variable).
  await sharp({create:{width:640,height:480,channels:3,background:'white'}}).jpeg().toFile(camera);
  avd=child(join(process.env.LOCALAPPDATA,'Android','Sdk','emulator','emulator.exe'),['-avd','pideck','-read-only','-no-window','-no-snapshot','-no-audio','-no-boot-anim','-gpu','host','-feature','-Vulkan','-memory','2048','-cores','2','-port','5590','-camera-back','imagefile:'+camera.slice(process.cwd().length+1).replaceAll('\\','/')]);
  await until('read-only AVD boot',()=>{if(avd.exitCode!==null||avd.failure)throw Error('emulator exit');try{return adb('shell','getprop','sys.boot_completed')==='1';}catch{return false;}},90000);
  check('disposable Android emulator',adb('emu','avd','name').startsWith('pideck')&&adb('shell','getprop','ro.kernel.qemu')==='1',{sdk:adb('shell','getprop','ro.build.version.sdk')});
  adb('shell','input','keyevent','82');
  adb('shell','cmd','connectivity','airplane-mode','disable');
  adb('emu','gsm','data','home');adb('shell','svc','wifi','enable');adb('shell','svc','data','enable');
  const hasNetwork=()=>/Active default network:\s*\d+/.test(adb('shell','dumpsys','connectivity'));
  await until('AVD network',()=>{try{return hasNetwork();}catch{return false;}},45000);
  check('install baseline 1.0.7',adb('install','-r',baseline).includes('Success')&&adb('shell','pm','clear',pkg)==='Success'&&adb('shell','dumpsys','package',pkg).includes('versionCode=8 '));
  const installed=adb('install','-r',apk);
  const info=adb('shell','dumpsys','package',pkg);
  check('same signature upgrade',installed.includes('Success')&&info.includes('versionCode=9 ')&&info.includes('versionName=1.0.8'),{version:'1.0.8',code:9});
  launch(); page=await view(); stage='camera request';
  report.networkErrors={}; report.webResponses={}; report.cors=[];
  page.on('console',msg=>{if(/CORS|Failed to load resource|net::ERR_/i.test(msg.text()) && report.cors.length<8) report.cors.push(msg.text().replace(/https?:\S+|[\w-]{32,}/g,'[redacted]').slice(0,220));});
  page.on('request',req=>{if(req.url()===origin+'/api/state'&&req.method()==='GET')mark('requestMs');});
  page.on('response',res=>{if(res.url()===origin+'/api/state'&&res.status()===200&&current?.hostStateMs!==undefined)mark('webStateMs');if(res.url().startsWith(origin+'/api/')){const k=res.status()+''; report.webResponses[k]=(report.webResponses[k]??0)+1;}});
  page.on('requestfailed',req=>{
    if(!req.url().startsWith(origin+'/api/'))return;
    const error=req.failure()?.errorText?.match(/net::ERR_[A-Z_]+/)?.[0]??'other';
    report.networkErrors[error]=(report.networkErrors[error]??0)+1;
  });
  await until('online WebView',()=>page.evaluate(()=>navigator.onLine));
  invite=(await manager.manageMobile({action:'invite'})).invite;
  const qr=await QRCode.toBuffer(invite.uri,{margin:5,scale:4,errorCorrectionLevel:'L'});
  await sharp({create:{width:640,height:480,channels:3,background:'white'}}).composite([{input:qr,left:145,top:166}]).jpeg({quality:100}).toFile(camera);
  await page.locator('.pairing-card footer button[data-primary]').first().click();
  const allow=await until('camera permission dialog',()=>{
    const xml=adb('exec-out','uiautomator','dump','/dev/tty');
    return xml.match(/permission_allow_foreground_only_button[^>]+bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
  },15000);
  adb('shell','input','tap',String((+allow[1]+ +allow[3])>>1),String((+allow[2]+ +allow[4])>>1));
  check('system camera permission granted',adb('shell','dumpsys','package',pkg).includes('android.permission.CAMERA: granted=true'));
  stage='ML Kit QR detection';
  await page.locator('#server-origin').waitFor({timeout:25000});
  report.qr='ML Kit camera';
  check('matching endpoint before approval',await page.locator('#server-origin').innerText()===origin&&approvalCount===0,{qr:report.qr});
  await page.locator('.pairing-card footer button[data-primary]').first().click();
  await until('approval received',()=>pending,30000);
  const digits=await page.locator('.pairing-card b').innerText();
  check('six digits match on phone and host',/^\d{6}$/.test(digits)&&pending.name.endsWith(' · '+digits));pending.resolve(true);
  await until('paired WebView',()=>page.locator('.mobile-sidebar-toggle:visible').count(),40000);
  const status=await manager.manageMobile({action:'status'});pairedId=status.devices[0]?.deviceId;
  check('one durable device session',status.devices.length===1&&!!pairedId&&httpCount('POST /api/pair/exchange 200')===1);
  if(process.argv.includes('--verify-origin-pin')){
    report.originPinVerified=await page.evaluate(async fakeOrigin=>{
      const storage=window.Capacitor.Plugins.SecureStorage;
      const keys=await storage.keys();let bearer;
      for(const key of keys){
        const value=await storage.get(key);
        try{const item=JSON.parse(value);if(item.serverOrigin&&item.deviceToken?.startsWith('pdm_')){bearer='Bearer '+item.deviceToken;break;}}catch{}
      }
      if(!bearer)return false;
      try{
        await window.Capacitor.Plugins.RelayHttp.request({id:crypto.randomUUID(),origin:fakeOrigin,path:'/api/state',method:'GET',authorization:bearer});
        return false;
      }catch(error){return error?.code==='relay-http-origin-mismatch';}
    },'https://relay-origin-mismatch.invalid');
    check('native bearer pinned to paired origin',report.originPinVerified===true);
  }
  await selectSession(); await send(1);
  check('real Quick Tunnel polling',httpCount('POST /api/mobile/poll 200')>0&&httpCount('POST /api/chat poll 200')>0);
  const front=()=>adb('shell','dumpsys','activity','activities').split('\n').find(l=>/topResumedActivity=|mResumedActivity:/.test(l))??'';
  const active=()=>page.evaluate(async()=> (await window.Capacitor.Plugins.App.getState()).isActive);
  for(let n=1;n<=cycles;n++) {
  check('foreground before Home',front().includes(pkg)&&await active());
  adb('shell','input','keyevent','3');await until('background',()=>front().includes('launcher')||front().includes('Launcher'));
  await until('Capacitor background after launcher transition',async()=>!await active(),12000);
  check('Android Home in foreground',!front().includes(pkg)&&!await active());
  adb('shell','svc','wifi','disable');adb('shell','svc','data','disable');
  const noNetwork=()=>/Active default network:\s*(none|null)/i.test(adb('shell','dumpsys','connectivity'));
  await until('offline',noNetwork,20000);
  check('background and disconnected',!front().includes(pkg)&&noNetwork());
  const states=httpCount('GET /api/state 200');
  // Deliberately bring the app forward *before* reconnecting so the first refresh fails.
  launch();await until('foreground still offline',async()=>front().includes(pkg)&&await active()&&noNetwork());
  await sleep(2200);
  check('chat retained offline',await page.locator('textarea:visible').count()===1 && (await text()).includes('ack-'+n+' complete'));
  const both=process.argv.includes('--dual');
  report.restoredRadios=both?'Wi-Fi + cellular':'cellular';
  // A native transport does not emit browser network events. Mutate only this in-memory
  // fixture while disconnected and require the new revision to render in the actual UI.
  session.title=title+' revision '+n;
  session.updatedAt=Date.now();
  check('new title not yet visible',!(await text()).includes(session.title));
  const reconnectAt=Date.now();
  current={round:n,start:reconnectAt};rounds.push(current);save();
  if(both) adb('shell','svc','wifi','enable');
  adb('emu','gsm','data','home');adb('shell','svc','data','enable');
  await until('network restored',hasNetwork,45000);mark('androidMs');
  await until('online after outage',()=>page.evaluate(()=>navigator.onLine),30000);mark('webOnlineMs');
  // Optional diagnostic control, deliberately unauthenticated. Never reuse this response for
  // application recovery or count a 401 as a successful state refresh.
  const control=current;
  const probe=process.argv.includes('--probe') ? page.evaluate(async url=>{
    const begin=performance.now();const samples=[];
    while(performance.now()-begin<55000){
      try {
        const result=await window.Capacitor.Plugins.CapacitorHttp.get({url,connectTimeout:3000,readTimeout:4000,disableRedirects:true});
        samples.push({elapsed:Math.round(performance.now()-begin),status:result.status});
        if(result.status===401)break;
      } catch {samples.push({elapsed:Math.round(performance.now()-begin),status:0});}
      await new Promise(r=>setTimeout(r,900));
    }
    return samples;
  },origin+'/api/state').then(samples=>{control.nativeControl=samples;save();},()=>{}):Promise.resolve();
  const radioState=adb('shell','dumpsys','connectivity');
  report.cellular=/TRANSPORT_CELLULAR|Transports: CELLULAR|type: MOBILE/.test(radioState);
  report.wifiEnabled=adb('shell','settings','get','global','wifi_on')==='1';
  check('Android and WebView back online',front().includes(pkg)&&await active()&&report.wifiEnabled===both,{radios:report.restoredRadios});
  await until('automatic state refresh',()=>httpCount('GET /api/state 200')>states,65000);
  report.recoveryMs=Date.now()-reconnectAt;
  current.recoveryMs=report.recoveryMs;
  await until('WebView rendered new session revision',()=>page.getByText(session.title,{exact:true}).filter({visible:true}).count(),35000);
  mark('renderedMs');
  check('foreground state refreshed',approvalCount===1 && current.hostStateMs!==undefined,{round:n,recoveryMs:current.recoveryMs,renderedMs:current.renderedMs});
  await send(n+1); mark('replyCompleteMs');await snap('02-resumed-'+n);
  check('fresh reply after outage '+n,current.nextPromptMs>=current.renderedMs,{...current}); current=undefined;
  }
  adb('shell','am','force-stop',pkg);await sleep(1200);launch();page=await view();
  await selectSession();await until('restored history',async()=>(await text()).includes('ack-'+(cycles+1)+' complete'));
  check('cold start restored without pairing',approvalCount===1&&httpCount('POST /api/pair/exchange 200')===1);
  await send(cycles+2);await snap('03-cold-start');
  check('no duplicate submissions',received.length===cycles+2&&new Set(received.map(r=>r.requestId)).size===cycles+2);
  const authBefore=httpCount('POST /api/mobile/poll 401')+httpCount('GET /api/state 401');
  await manager.manageMobile({action:'revoke',deviceId:pairedId});
  await until('revoked client',()=>page.locator('.pairing-card footer button[data-primary]').count(),45000);
  check('revocation returned to pairing',!(await manager.manageMobile({action:'status'})).devices.length && httpCount('POST /api/mobile/poll 401')+httpCount('GET /api/state 401')>authBefore);
  check('no host 5xx',!Object.keys(report.http).some(k=>/ 5\d\d$/.test(k)));
  await snap('04-revoked');report.chatOk=true;report.ok=true;
} catch(e){
  report.failedAt=stage;report.reason=String(e.message).split('\n')[0].replace(/https?:\S+|[\w-]{32,}/g,'[redacted]').slice(0,160);
  if(avd?.problem)report.emulator=avd.problem;
  if(page&&!page.isClosed()) report.screen=await text().then(s=>s.replace(/https?:\S+|[\w-]{32,}|\d{6}/g,'[redacted]').slice(0,380)).catch(()=>null);
  process.exitCode=1;
} finally {
  pending?.resolve(false);tunnel?.kill();
  if(avd?.pid && avd.exitCode===null){try{adb('emu','kill');}catch{avd.kill();}}
  for(const proc of [avd,tunnel]){proc?.stdout.destroy();proc?.stderr.destroy();proc?.unref();}
  await device?.close().catch(()=>{});manager?.server?.closeAllConnections();await manager?.stop().catch(()=>{});
  rmSync(tmp,{recursive:true,force:true,maxRetries:5,retryDelay:500});
  report.finished=new Date();save();console.log(JSON.stringify({ok:report.ok,failedAt:report.failedAt,reason:report.reason,screen:report.screen,emulator:report.emulator,http:report.http}));
  process.exit(process.exitCode??0);
}
