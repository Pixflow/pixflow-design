import type {BrowserSite} from './browser-sites';
export type ConnectionState = 'direct'|'permission'|'connected'|'unavailable'|'missing-host'|'timeout'|'denied'|'reconnect';

// The gateway returns HTTP 200 for a live tray even when the selected
// installation is no longer connected. Read the complete, bounded reply.
function healthState(status:number, bytes:string, site?:BrowserSite):ConnectionState {
 if(status===401||status===403)return 'denied';
 if(status!==200||!bytes)return 'unavailable';
 try {
  const health=JSON.parse(new TextDecoder().decode(Uint8Array.from(bytes,c=>c.charCodeAt(0))));
  if(health?.code==='PIXFLOW_PAIRING_REJECTED')return 'denied';
  if(health?.code==='PIXFLOW_SITE_NOT_CONNECTED')return 'reconnect';
  if(health?.ok!==true||health.runtimeState==='unavailable')return 'unavailable';
  if(site&&health.site?.key!==site.siteKey)return 'reconnect';
  return 'connected';
 }catch{return 'unavailable';}
}

/** Bounded read-only probe. Opening settings never starts or replays a run. */
export function probeBridge(runtime:any, origin:string, bridge:string, timeoutMs=7000,hostName='dev.pixflow.bridge_prototype', site?:BrowserSite):Promise<ConnectionState>{
 return new Promise(resolve=>{
  let port:any,finished=false,status=0,healthStarted=false;
  let bytes='';
  const finish=(state:ConnectionState)=>{if(finished)return;finished=true;clearTimeout(timer);try{port?.disconnect();}catch{}resolve(state);};
  const timer=setTimeout(()=>finish('timeout'),timeoutMs);
  if(site&&site.siteOrigin!==origin){finish('denied');return;}
  const health=()=>{
   if(finished||healthStarted)return;
   healthStarted=true;
   const url=new URL('/api/health',bridge);
   if(site)url.searchParams.set('access','1');
   port.postMessage({id:'popup-health',type:'request',origin,url:url.href,method:'GET',
    ...(site?{headers:{'x-pixflow-site-key':site.siteKey}}:{})});
  };
  try{
   port=runtime.connectNative(hostName);
   port.onDisconnect.addListener(()=>{const error=runtime.lastError?.message||'';finish(/not found|not registered|host manifest/i.test(error)?'missing-host':'unavailable');});
   port.onMessage.addListener((message:any)=>{
    if(finished)return;
    if(site&&message.id==='enroll'){
     if(message.type==='enrolled')health();
     else finish(message.type==='error' && message.error==='Bridge could not connect this site'?'reconnect':'unavailable');
     return;
    }
    if(message.id!=='popup-health'||!healthStarted)return;
    if(message.type==='headers')status=message.status;
    else if(message.type==='chunk'){
     try {
      if(typeof message.data!=='string'||message.data.length>65536)return finish('unavailable');
      bytes+=atob(message.data);
      if(bytes.length>65536)return finish('unavailable');
      port.postMessage({id:'popup-health',type:'ack'});
     }catch{finish('unavailable');}
    }
    else if(message.type==='end')finish(healthState(status,bytes,site));
    else if(message.type==='error')finish('unavailable');
   });
   // Enrollment is per native process: another approved site may be active globally.
   if(site)port.postMessage({id:'enroll',type:'enroll',site,userApproved:false});else health();
  }catch{finish('unavailable');}
 });
}
