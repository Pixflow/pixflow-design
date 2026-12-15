import {probeBridge} from './connection-status';
import {discoverBrowserSites, validateBrowserSite, type BrowserSite} from './browser-sites';
import {enrollNativeSite} from './native-enroll';
import {automaticConnection} from './automatic-connection';
import {reconnectRequest} from './reconnect-request';
declare const chrome:any;
const configPromise=fetch(chrome.runtime.getURL('config.json')).then(r=>r.json());
const requestedSites = new Map<string, BrowserSite>();
async function configuration(){
 const config=await configPromise;
 if(!config.discoverPairedSite)return config;
 const stored=await chrome.storage.local.get(['rememberedSites','sites','directSites']);
 const candidates=[...await discoverBrowserSites(chrome), ...requestedSites.values()];
 const remembered=(stored.rememberedSites||[]).map((site:any)=>validateBrowserSite(site,site?.siteOrigin)).filter(Boolean) as BrowserSite[];
 const sites=[...new Set([...candidates.map(site=>site.siteOrigin),...remembered.map(site=>site.siteOrigin),...(stored.sites||[]),...(stored.directSites||[])])];
 return {...config,sites,candidates:[...candidates,...remembered]};
}
const pattern=(origin:string)=>{const u=new URL(origin);return u.protocol+'//'+u.hostname+'/*';};
const disabledOrigins=new Set<string>();
async function enabled(origin:string){
 if(disabledOrigins.has(origin))return false;
 const s=await chrome.storage.local.get('sites');
 const allowed=(s.sites||[]).includes(origin)&&await chrome.permissions.contains({origins:[pattern(origin)]});
 return allowed&&!disabledOrigins.has(origin);
}
// Invalidate admissions as well as established ports before asynchronous cleanup.
let permissionGeneration=0;
// Consent writes must retain operation order across asynchronous storage reads.
let consentWrites=Promise.resolve();
function persistConsent(operation:()=>Promise<void>){
 const result=consentWrites.then(operation);consentWrites=result.catch(()=>{});return result;
}
const connections=new Set<{origin:string;close:(disabled?:boolean)=>void}>();
function invalidateConnections(origin?:string){
 permissionGeneration++;
 for(const connection of connections)if(!origin||connection.origin===origin)connection.close(true);
}
async function connectRemembered(origin:string){
 const config=await configuration();
 const site=config.candidates?.find((site:BrowserSite)=>site.siteOrigin===origin);
 if(site&&await enabled(origin)){
  await enrollNativeSite(chrome.runtime,config.hostName,site);
 }
}
let registrationWrites=Promise.resolve();
function registrations(){
 const result=registrationWrites.then(updateRegistrations);
 registrationWrites=result.catch(()=>{});
 return result;
}
async function updateRegistrations(){
 const config=await configuration(),s=await chrome.storage.local.get('sites');
 await chrome.scripting.unregisterContentScripts();
 for(const [index,origin] of (s.sites||[]).entries()){
  if(!config.sites.includes(origin)||!await enabled(origin))continue;
  await chrome.scripting.registerContentScripts([
   {id:'pixflow-content-'+index,matches:[pattern(origin)],js:['content.js'],runAt:'document_start',allFrames:false},
   {id:'pixflow-page-'+index,matches:[pattern(origin)],js:['page.js'],runAt:'document_start',world:'MAIN',allFrames:false}
  ]);
 }
}
const reconcile = automaticConnection(chrome, configuration, async origin => {
 const generation=permissionGeneration;
 await persistConsent(async()=>{
  const stored=await chrome.storage.local.get(['sites','directSites']);
  if(disabledOrigins.has(origin)||(stored.directSites||[]).includes(origin)||generation!==permissionGeneration)return;
  if(!await chrome.permissions.contains({origins:[pattern(origin)]})||generation!==permissionGeneration)return;
  const sites=new Set<string>(stored.sites||[]);sites.add(origin);
  await chrome.storage.local.set({sites:[...sites]});
  const config=await configuration();
  const candidate=config.candidates?.find((site:BrowserSite)=>site.siteOrigin===origin);
  if(candidate){const previous=await chrome.storage.local.get('rememberedSites');await chrome.storage.local.set({rememberedSites:[...(previous.rememberedSites||[]).filter((site:BrowserSite)=>site.siteOrigin!==origin),candidate]});}
  if(generation!==permissionGeneration||!await chrome.permissions.contains({origins:[pattern(origin)]})){
   sites.delete(origin);await chrome.storage.local.set({sites:[...sites]});return;
  }
 });
 if(generation!==permissionGeneration||!await enabled(origin))return;
 await registrations();
 await connectRemembered(origin);
 for(const tab of await chrome.tabs.query({url:pattern(origin)})){
  if(!tab.url||new URL(tab.url).origin!==origin||generation!==permissionGeneration||!await enabled(origin))continue;
  await chrome.scripting.executeScript({target:{tabId:tab.id},files:['content.js']});
  if(generation!==permissionGeneration||!await enabled(origin))continue;
  await chrome.scripting.executeScript({target:{tabId:tab.id},world:'MAIN',files:['page.js']});
 }
});
const refresh=()=>void reconcile().catch(()=>{});
const reconnect = reconnectRequest(chrome, reconcile, site => {
 requestedSites.set(site.siteOrigin, site);
 if(requestedSites.size>50)requestedSites.delete(requestedSites.keys().next().value!);
});
chrome.runtime.onMessageExternal?.addListener((message:any,sender:any,reply:any)=>{
 if(message?.type!=='pixflow-bridge-reconnect')return;
 void reconnect(message,sender).then(reply,()=>reply({state:'unavailable'}));
 return true;
});
chrome.runtime.onInstalled.addListener(refresh);
chrome.runtime.onStartup.addListener(refresh);
chrome.alarms?.create('pixflow-reconnect',{periodInMinutes:0.5});
chrome.alarms?.onAlarm.addListener((alarm:any)=>{if(alarm.name==='pixflow-reconnect')refresh();});
chrome.permissions.onAdded?.addListener(refresh);
chrome.tabs.onActivated?.addListener(refresh);
chrome.tabs.onUpdated?.addListener((_id:number,change:any)=>{if(change.status==='complete')refresh();});
chrome.permissions.onRemoved.addListener(()=>{invalidateConnections();void registrations().catch(()=>{});});
chrome.runtime.onMessage.addListener((message:any,sender:any,reply:any)=>{
 if(sender.id!==chrome.runtime.id||!sender.url?.startsWith(chrome.runtime.getURL('')))return;
 void (async()=>{
  const config=await configuration();
  if(message.type==='configuration'){reply({sites:config.sites,candidates:config.candidates?.map((s:BrowserSite)=>({siteOrigin:s.siteOrigin,siteKey:s.siteKey,siteUrl:s.siteUrl})),enabled:(await chrome.storage.local.get('sites')).sites||[]});return;}
  if(!config.sites.includes(message.origin))throw new Error('Site not configured');
  if(message.type==='pair'){
   if(!config.discoverPairedSite || sender.url !== chrome.runtime.getURL('popup.html')) throw Error('Open the Pixflow Bridge extension to connect this site.');
   const site=(await discoverBrowserSites(chrome,true)).find(candidate=>candidate.siteKey===message.siteKey && candidate.siteOrigin===message.origin);
   if(!site)throw Error('The active WordPress site changed. Reopen the extension on that site.');
   await enrollNativeSite(chrome.runtime,config.hostName,site,undefined,true);
   await persistConsent(async()=>{
    const stored=await chrome.storage.local.get(['rememberedSites','approvedInstallations','directSites']);
    const direct=new Set<string>(stored.directSites||[]);
    if(!await chrome.permissions.contains({origins:[pattern(site.siteOrigin)]}))direct.add(site.siteOrigin);
    await chrome.storage.local.set({
     rememberedSites:[...(stored.rememberedSites||[]).filter((s:BrowserSite)=>s.siteKey!==site.siteKey),site],
     approvedInstallations:{...stored.approvedInstallations,[site.siteOrigin]:site.siteKey},directSites:[...direct],
    });
   });
   const [tab]=await chrome.tabs.query({active:true,lastFocusedWindow:true});
   if(tab?.id && tab.url && new URL(tab.url).origin===site.siteOrigin){
    await chrome.scripting.executeScript({target:{tabId:tab.id}, world:'MAIN', args:[site.siteKey], func:(key:string)=>{
     const w=window as any;
     const config=w.__PIXFLOW_DESIGN_WORDPRESS__??w.pixflowDesignWpAdmin??w.pixflowDesignShell;
     if(config?.siteHash===key)window.dispatchEvent(new CustomEvent('pixflow-design:bridge-reconnect-request',{detail:{source:'native-extension'}}));
    }}).catch(()=>{}); // A navigation can finish between approval and notification.
   }
   reply({ok:true});return;
  }
  if(message.type==='status'){
   const stored=(await chrome.storage.local.get('sites')).sites||[];
   if(!stored.includes(message.origin)||disabledOrigins.has(message.origin)){
    const site=config.candidates?.find((s:BrowserSite)=>s.siteOrigin===message.origin && s.siteKey===message.siteKey);
    const {approvedInstallations}=await chrome.storage.local.get('approvedInstallations');
    if(site && approvedInstallations?.[message.origin]===site.siteKey){
     const state=await probeBridge(chrome.runtime,message.origin,config.bridge,7000,config.hostName,site);
     reply({state,direct:true});return;
    }
    reply({state:'direct'});return;
   }
   if(!await enabled(message.origin)){reply({state:'permission'});return;}
   const generation=permissionGeneration;
   // The probe restores on its own native port. A separate restore hid pairing failures.
   const site=config.candidates?.find((candidate:BrowserSite)=>candidate.siteOrigin===message.origin && (!message.siteKey || candidate.siteKey===message.siteKey));
   if(message.siteKey && !site){reply({state:'reconnect'});return;}
   const state=await probeBridge(chrome.runtime,message.origin,config.bridge,7000,config.hostName,site);
   reply({state:generation===permissionGeneration&&await enabled(message.origin)?state:'permission'});return;
  }
  const generation=permissionGeneration;
  if(message.type==='disable'){disabledOrigins.add(message.origin);invalidateConnections(message.origin);}
  else if(message.type!=='enable')throw new Error('Unknown operation');
  await persistConsent(async()=>{
   const stored=await chrome.storage.local.get(['sites','directSites','rememberedSites','approvedInstallations']);
   const sites=new Set<string>(stored.sites||[]),directSites=new Set<string>(stored.directSites||[]);
   if(message.type==='enable'){
    const granted=await chrome.permissions.contains({origins:[pattern(message.origin)]});
    if(generation!==permissionGeneration||!granted)throw new Error('Site access changed; enable the connection again');
    sites.add(message.origin);
    const candidate=config.candidates?.find((site:BrowserSite)=>site.siteOrigin===message.origin);
    if(config.discoverPairedSite && (!candidate || candidate.siteKey!==message.siteKey))throw Error('The selected installation changed; select it again');
    if(candidate){
     if(stored.approvedInstallations?.[message.origin]!==candidate.siteKey)throw Error('Connect this site first.');
     stored.approvedInstallations={...stored.approvedInstallations,[message.origin]:candidate.siteKey};
     stored.rememberedSites=[...(stored.rememberedSites||[]).filter((site:BrowserSite)=>site.siteOrigin!==message.origin),candidate];
    }
    directSites.delete(message.origin);
   }else {
    sites.delete(message.origin);directSites.add(message.origin);
    if(stored.approvedInstallations)delete stored.approvedInstallations[message.origin];
   }
   await chrome.storage.local.set({...stored,sites:[...sites],directSites:[...directSites]});
   if(message.type==='enable'){
    const granted=await chrome.permissions.contains({origins:[pattern(message.origin)]});
    if(generation!==permissionGeneration||!granted){
     sites.delete(message.origin);await chrome.storage.local.set({sites:[...sites]});
     throw new Error('Site access changed; enable the connection again');
    }
    disabledOrigins.delete(message.origin);
   }
  });
  await registrations();
  if(message.type==='enable')await connectRemembered(message.origin);
  for(const tab of await chrome.tabs.query({url:pattern(message.origin)})){
   if(new URL(tab.url).origin!==message.origin)continue;
   if(message.type==='enable'){
    await chrome.scripting.executeScript({target:{tabId:tab.id},files:['content.js']});
    await chrome.scripting.executeScript({target:{tabId:tab.id},world:'MAIN',files:['page.js']});
   }else await chrome.tabs.sendMessage(tab.id,{type:'disable'}).catch(()=>{});
  }
  reply({ok:true});
 })().catch(e=>reply({error:e.message}));return true;
});
chrome.runtime.onConnect.addListener((port:any)=>{
 const generation=permissionGeneration;
 let closed=false,native:any;
 const origin=port.sender?.origin;
 const connection={origin,close(disabled=false){
  if(closed)return;closed=true;connections.delete(connection);
  if(disabled){try{port.postMessage({type:'disabled'});}catch{}}
  try{native?.disconnect();}catch{}
  try{port.disconnect();}catch{}
 }};
 port.onDisconnect.addListener(()=>connection.close());
 void (async()=>{
  const config=await configuration();
  if(port.name!=='pixflow-native-prototype'||port.sender?.frameId!==0||!config.sites.includes(origin)||!await enabled(origin)||generation!==permissionGeneration||closed){connection.close(true);return;}
  native=chrome.runtime.connectNative(config.hostName||'dev.pixflow.bridge_prototype');connections.add(connection);
  const site=config.candidates?.find((site:BrowserSite)=>site.siteOrigin===origin);
  if(site){await enrollNativeSite(chrome.runtime,config.hostName,site,native);if(closed||generation!==permissionGeneration||!await enabled(origin)){connection.close(true);return;}}
  let responses=Promise.resolve(),delivery=Promise.resolve();
  native.onMessage.addListener((message:any)=>{
   responses=responses.then(async()=>{
    if(closed)return;
    if(!await enabled(origin)){connection.close(true);return;}
    if(!closed)port.postMessage(message);
   }).catch(()=>connection.close());
  });
  native.onDisconnect.addListener(()=>{void chrome.runtime.lastError;connection.close();});
  port.onMessage.addListener((message:any)=>{
   if(message.type==='discover'||message.type==='enroll'){connection.close(true);return;}
   delivery=delivery.then(async()=>{
    if(closed)return;
    if(!await enabled(origin)){connection.close(true);return;}
    if(!closed)native.postMessage({...message,origin});
   }).catch(()=>connection.close());
  });
  if(!closed)port.postMessage({type:'ready',bridge:config.bridge});
 })().catch(()=>connection.close());
});
