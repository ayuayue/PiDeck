/** Standalone protocol check, NOT shipped with the app. From repo root:
 * node mobile-capacitor/e2e-native/legacy-worker-check.mjs --local
 * node mobile-capacitor/e2e-native/legacy-worker-check.mjs --worker [--local-proxy]
 * Random, disposable namespace and certificate; never reads a user's relay settings.
 */
import { randomBytes, randomInt, X509Certificate } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as httpServer, request as httpRequest } from 'node:http';
import { createServer as tlsServer, connect as tlsConnect } from 'node:tls';
import { createServer as tcpServer } from 'node:net';
import { once } from 'node:events';
import { join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { WebSocket, WebSocketServer, createWebSocketStream } from 'ws';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { Client } from 'undici';
import { createServer as h2Server, connect as h2Connect } from 'node:http2';
import { loadTsCommonJs } from '../../tests/helpers/loadTsCommonJs.mjs';

const args = process.argv.slice(2);
const concurrent=args.includes('--overlap');
const multiplex=args.includes('--h2');
for(const flag of ['--overlap','--h2'])if(args.includes(flag))args.splice(args.indexOf(flag),1);
if (!['--local','--worker'].includes(args[0]) || args.length > 2 || (args.length === 2 && (args[1] !== '--local-proxy' || args[0] !== '--worker'))) throw Error('Explicit --local or --worker [--local-proxy] required');
const remote = args[0] === '--worker';
const domain = 'relay.caoayu.top', origin = `https://${domain}`;
const agent = args.includes('--local-proxy') ? new HttpsProxyAgent('http://127.0.0.1:7890') : undefined;
const { MobileHost } = loadTsCommonJs('src/main/web/MobileHost.ts',{globals:{fetch,Response,ReadableStream}});
const { mobileRelay } = loadTsCommonJs('src/main/web/remoteAccess/mobileRelay.ts');
const { createMobileService } = loadTsCommonJs('src/renderer/src/mobile/mobileService.ts',{globals:{fetch,Headers,Request,Response,ReadableStream,TransformStream,DOMException,EventTarget,Event,MessageEvent,CustomEvent}});
const dir = mkdtempSync(resolve('.alma/legacy-worker-'));
const tmp = join(dir,'private'); mkdirSync(tmp);
const out = join(dir,'report.json');
let stage = 'initialization', host, phone, edge, client, port, emit, device, expired = 0, approvals = 0;
const events = [], sessions = new Set(), transport = new Set(), stored = new Map();
const proof = {innerTransport:multiplex?'h2':'http/1.1',concurrent,started:new Date(), mode:remote?'public-worker':'local-loopback', worker:remote?domain:null, proxy:!!agent, ok:false, checks:[], http:[], links:[], runtime:'Node endpoints; production MobileHost, MobilePairing and createMobileService; synthetic agent; memory storage; test-only WSS/inner TLS bridge; no APK, iPhone, camera, Named Tunnel or real user data'};
const save = () => writeFileSync(out,JSON.stringify(proof,null,2));
console.log('Evidence:',out); save();
function check(label, value) {
  stage = label;
  proof.checks.push({label,pass:!!value}); save();
  if (!value) throw Error('assertion');
  console.log('PASS',label);
}
const desktopName = 'Isolated relay test · '+randomInt(100000,1000000);
const deps = {
  listProjects:()=>[{id:'project',name:'Sandbox'}],listCatalogSessions:async()=>[{id:'session',projectId:'project',title:'Protocol check'}],
  listSessionRuntimes:()=>[],listPendingUiRequests:()=>[],listAgentProfiles:()=>[],listModels:async()=>[],getSessionIdForAgent:()=>'session',
  subscribePiEvents(fn){emit = event=>fn('agent',event);return ()=>{};},
  mobileDeliveryStatus:(_,id)=>events.some(e=>e.id===id)?'accepted':'missing',
  sendSessionPrompt:async(body,from)=>{
    const n = events.length+1;
    if (!device || from!==device || body.message!==`fixture-${n}` || body.sessionId!=='session') return {accepted:false};
    events.push({id:body.requestId});
    emit({type:'message_start',message:{role:'assistant',id:`answer${n}`}});
    emit({type:'message_update',assistantMessageEvent:{type:'text_delta',delta:`relay-reply-${n}`}});
    emit({type:'agent_settled'}); return {accepted:true};
  },
};
const storage = {get:async k=>stored.get(k)??null,set:async(k,v)=>stored.set(k,v),remove:async k=>stored.delete(k)};
async function startHost(initial) {
  const relay = mobileRelay({file:join(tmp,'relay.json')});
  const unexpected = async()=>{throw Error('unrequested transport');};
  host = new MobileHost(deps,join(tmp,'devices.json'),unexpected,async name=>{approvals++;return name===desktopName;},unexpected,relay);
  if (initial) {
    const probe=tcpServer();probe.listen(0,'127.0.0.1');await once(probe,'listening');port=probe.address().port;
    await new Promise(r=>probe.close(r));
    await host.manage({action:'relay-save',relay:{origin,port,external:true}});
  }
  const state=await host.manage({action:'enable',channel:'cloudflareRelay'});
  check(initial?'fresh isolated fixed-origin listener':'same origin and port after desktop restart',state.state==='ready'&&state.baseURL===origin&&state.relay?.port===port&&!state.relay.hasToken&&host.listener.server.address().address==='127.0.0.1'&&host.listener.server.address().port===port);
  return state;
}
function identity() {
  const pem = execFileSync('openssl',['req','-newkey','ec','-pkeyopt','ec_paramgen_curve:P-256','-nodes','-x509','-days','1','-subj',`/CN=${domain}`,'-addext',`subjectAltName=DNS:${domain}`,'-keyout','-','-out','-'],{encoding:'utf8',stdio:['ignore','pipe','pipe']});
  return {key:pem.match(/-----BEGIN PRIVATE KEY-----[\s\S]*?-----END PRIVATE KEY-----/)[0],cert:pem.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/)[0]};
}
const serverId = identity(), phoneId = identity();
// Only the test client's ephemeral cert can access the disposable HTTP handler.
const gateway = multiplex ? h2Server() : httpServer();
let pendingPoll, longPoll;
gateway.on('request',(req,res)=>{
  const path=req.url;
  if (!['/api/events?transport=poll','/api/state','/api/chat?transport=poll','/api/mobile/poll','/api/chat/status','/api/pair/exchange'].includes(path)) {res.writeHead(403).end();return;}
  // The first poll drains the initial state; only the second one can block.
  if(pendingPoll && path==='/api/mobile/poll' && proof.http.some(h=>h.path===path&&h.status===200)) {
    longPoll=res;pendingPoll.resolve();pendingPoll=undefined;
  }
  const fields=Object.fromEntries(Object.entries(req.headers).filter(([k])=>!k.startsWith(':')));
  const upstream=httpRequest({host:'127.0.0.1',port,path,method:req.method,headers:{...fields,host:domain,'x-forwarded-proto':'https'},agent:false},response=>{
    const headers={...response.headers};delete headers.connection;delete headers['keep-alive'];delete headers['transfer-encoding'];
    proof.http.push({path,status:response.statusCode,authenticated:!!req.headers.authorization});
    res.writeHead(response.statusCode,headers);response.on('error',()=>res.destroy());response.pipe(res);
  });
  upstream.on('error',()=>res.destroy());res.on('close',()=>upstream.destroy());req.pipe(upstream);
});
gateway.keepAliveTimeout=45000;
const tlsEdge=tlsServer({...serverId,ca:phoneId.cert,requestCert:true,rejectUnauthorized:true,ALPNProtocols:[multiplex?'h2':'http/1.1'],minVersion:'TLSv1.3'},sock=>{
  if(!sock.authorized || sock.getPeerCertificate().fingerprint256!==new X509Certificate(phoneId.cert).fingerprint256) return sock.destroy();
  gateway.emit('connection',sock);
});
async function localEdge(){
  edge=new WebSocketServer({host:'127.0.0.1',port:0,perMessageDeflate:false});await once(edge,'listening');
  let desktop;
  edge.on('connection',(socket,req)=>{
    socket.on('error',()=>{});
    const p=new URL(req.url,'http://localhost').searchParams;
    if(p.get('role')==='desktop'){desktop=socket;return;}
    const other=desktop;
    socket.on('message',data=>other.send(data));other.on('message',data=>socket.send(data));
  });
}
async function link(n){
  const info={n,upgrades:[],bytesFromPhone:0,bytesFromDesktop:0};proof.links.push(info);
  const env=randomBytes(24).toString('base64url'),key=randomBytes(32).toString('base64url');
  async function dial(role){
    stage=`${role} WebSocket ${n}`;
    const endpoint=new URL(remote?`wss://${domain}/v1/tunnel`:`ws://127.0.0.1:${edge.address().port}/v1/tunnel`);
    endpoint.search=new URLSearchParams({role,env,key});
    const socket=new WebSocket(endpoint,{agent,perMessageDeflate:false,followRedirects:false,handshakeTimeout:15000,maxPayload:1024*1024});
    sessions.add(socket);socket.on('error',e=>{info[role+'Error']=e.code??'socket';});
    socket.on('close',code=>{info[role+'Close']=code;});
    socket.on('upgrade',r=>info.upgrades.push({role,status:r.statusCode,outerTLS:!!r.socket.authorized}));
    socket.on('message',buf=>{info[role==='phone'?'bytesFromDesktop':'bytesFromPhone']+=buf.length;});
    await once(socket,'open');
    const duplex=createWebSocketStream(socket);duplex.on('error',()=>{});transport.add(duplex);return duplex;
  }
  const desktop=await dial('desktop');tlsEdge.emit('connection',desktop);
  const mobile=await dial('phone');
  check(`paired WebSockets ${n}`,info.upgrades.length===2&&info.upgrades.every(u=>u.status===101&&(!remote||u.outerTLS)));
  stage=`inner TLS handshake ${n}`;
  const stream=tlsConnect({...phoneId,ca:serverId.cert,servername:domain,socket:mobile,ALPNProtocols:[multiplex?'h2':'http/1.1'],minVersion:'TLSv1.3',rejectUnauthorized:true});
  transport.add(stream);stream.on('error',err=>{info.tlsError=err.code;});stream.setTimeout(20000,()=>stream.destroy());
  await once(stream,'secureConnect',{signal:AbortSignal.timeout(18000)});
  info.alpn=stream.alpnProtocol;
  check(`negotiated ${proof.innerTransport} ${n}`,info.alpn===proof.innerTransport);
  info.tls=stream.getProtocol();info.peerPin=stream.getPeerCertificate().fingerprint256===new X509Certificate(serverId.cert).fingerprint256;
  check(`private TLS 1.3 and certificate pin ${n}`,stream.authorized&&info.peerPin&&info.tls==='TLSv1.3');
  let used=false;
  if(multiplex){
    client=h2Connect(origin,{createConnection:()=>stream});
    client.on('error',err=>{info.h2Error=err.code;});
    client.on('goaway',(code,id)=>{info.goaway={code,id};});
    client.on('remoteSettings',()=>{info.serverSettings=true;});
  } else
  client=new Client(origin,{pipelining:1,connect:(_,cb)=>{if(used)return cb(Error('second socket forbidden'));used=true;cb(null,stream);}});
  phone=createMobileService({origin,storage,onUnauthorized:()=>expired++,nativeFetch:async(url,options)=>{
    if(new URL(url).origin!==origin)throw Error('unexpected origin');
    const headers=new Headers(options.headers);headers.set('origin','capacitor://localhost');
    if(multiplex){
      const target=new URL(url);
      const req=client.request({':path':target.pathname+target.search,':method':options.method??'GET',...Object.fromEntries(headers)},{signal:options.signal});
      const chunks=[];
      const result=await new Promise((resolve,reject)=>{
        let status;
        req.on('response',fields=>{status=fields;});
        req.on('data',chunk=>chunks.push(chunk));
        req.on('end',()=>status&&!req.aborted?resolve(status):reject(Error('missing response')));
        req.on('error',reject);
        req.on('close',()=>{if(!req.readableEnded||req.aborted){info.reset=req.rstCode;reject(Error('incomplete response'));}});
        req.end(options.body);
      });
      return new Response(Buffer.concat(chunks),{status:result[':status'],headers:Object.fromEntries(Object.entries(result).filter(([k])=>!k.startsWith(':')))});
    }
    return fetch(url,{...options,headers,dispatcher:client});
  }});
}
async function disconnect(){
  phone?.dispose();phone=undefined;
  for(const sock of transport)sock.destroy();transport.clear();
  for(const sock of sessions)sock.terminate();sessions.clear();
  await client?.destroy();client=undefined;
  await host?.dispose();host=undefined;
}
async function message(n){
  stage=`chat response ${n}`;
  const response=await phone.fetch('/api/chat',{method:'POST',signal:AbortSignal.timeout(25000),body:JSON.stringify({id:'session',messageId:`test-${n}`,messages:[{id:`test-${n}`,role:'user',content:`fixture-${n}`}]})});
  const wire=await response.text();
  check(`unique authenticated chat and complete poll reply ${n}`,response.ok&&events.length===n&&wire.includes(`relay-reply-${n}`)&&wire.includes('[DONE]')&&proof.http.some(r=>r.path==='/api/mobile/poll'&&r.authenticated&&r.status===200));
}
try {
  if (!remote) await localEdge();
  const first=await startHost(true);await link(1);
  stage='pair exchange';await phone.pair(first.invite.uri,desktopName);
  const paired=await host.manage({action:'status'});device=paired.devices[0]?.deviceId;
  check('one synthetic approval and real device authorization',approvals===1&&!!device&&paired.devices.length===1&&phone.transport==='poll'&&stored.size===1);
  stage='read session';const state=await (await phone.fetch('/api/state')).json();
  check('session visible',state.sessions.some(s=>s.id==='session'));
  if(concurrent){
    stage='initial event stream';
    const abort=new AbortController();
    const stream=await phone.fetch('/api/events',{signal:abort.signal});
    const reader=stream.body.getReader();pendingPoll=Promise.withResolvers();
    const ready=pendingPoll.promise;
    const firstFrame=await reader.read();
    check('event stream delivered initial state',!firstFrame.done&&new TextDecoder().decode(firstFrame.value).includes('Protocol check'));
    const background=reader.read().catch(()=>undefined);
    await Promise.race([ready,wait(5000,undefined,{ref:false}).then(()=>{throw Error('no poll')})]);
    await wait(120);
    check('real event poll pending before chat',longPoll&&!longPoll.writableEnded&&!longPoll.destroyed);
    const begin=performance.now();
    try {await message(1);} finally {
      proof.overlap={elapsedMs:Math.round(performance.now()-begin),stillPending:!longPoll.writableEnded&&!longPoll.destroyed};
    }
    abort.abort();await background;
    check('complete reply arrived before pending event poll ended',proof.overlap.stillPending);
  }else await message(1);
  await disconnect();await wait(250);
  const second=await startHost(false);await link(2);
  check('service restart and fresh sockets keep authorization',second.devices.length===1&&second.devices[0].deviceId===device&&!second.invite&&await phone.restore());
  stage='reconnect';await phone.resume({initial:true});await message(2);
  check('no second pairing or duplicate dispatch',approvals===1&&proof.http.filter(r=>r.path==='/api/pair/exchange').length===1&&new Set(events.map(e=>e.id)).size===2&&proof.http.filter(r=>r.path==='/api/chat?transport=poll').length===2);
  stage='revoke';await host.manage({action:'revoke',deviceId:device});
  const rejected=await phone.fetch('/api/state').then(()=>false,e=>e.message==='Mobile authentication expired');
  check('revoked device receives 401 and clears local credential',rejected&&expired===1&&stored.size===0&&proof.http.at(-1)?.status===401);
  check('both links carried encrypted traffic without upstream 5xx',proof.links.every(l=>l.bytesFromPhone>0&&l.bytesFromDesktop>0)&&proof.http.every(h=>h.status<500));
  proof.ok=true;
} catch (err) {
  proof.error={stage,kind:err.name,code:[err.code,err.cause?.code].find(c=>typeof c==='string'&&/^[A-Z_0-9]+$/.test(c))??'FAILED',status:/Unexpected server response: (\d+)/.exec(err.message)?.[1]};
  console.error('FAIL',proof.error);process.exitCode=1;
} finally {
  await disconnect();if(edge){for(const sock of edge.clients)sock.terminate();edge.close();}
  gateway.closeAllConnections?.();agent?.destroy();stored.clear();rmSync(tmp,{recursive:true,force:true});
  proof.finished=new Date();save();console.log('RESULT',proof.checks.filter(c=>c.pass).length,'/',proof.checks.length,proof.ok);
}
