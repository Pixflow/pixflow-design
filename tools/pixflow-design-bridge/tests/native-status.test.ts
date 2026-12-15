import {test} from 'node:test';
import assert from 'node:assert/strict';
import {probeBridge} from '../native-messaging/src/connection-status';
function fixture(){
 const events=()=>{let callback=(message?:any)=>{};return {addListener(fn:typeof callback){callback=fn;},emit(value?:any){callback(value);}};};
 const port={onMessage:events(),onDisconnect:events(),sent:[] as any[],closed:false,postMessage(message:any){this.sent.push(message);},disconnect(){this.closed=true;}};
 const runtime={connectNative:()=>port,lastError:undefined as {message:string}|undefined};return {port,runtime};
}
test('HTTP 200 is not enough when the selected installation is unavailable or has lost access',async()=>{
 const site={siteKey:'a'.repeat(64),siteOrigin:'https://example.test',siteUrl:'https://example.test',siteLabel:'QA'};
 for(const [body,expected] of [
  [{ok:true,site:null,code:'PIXFLOW_SITE_NOT_CONNECTED'},'reconnect'],
  [{ok:true,site:{key:site.siteKey},code:'PIXFLOW_PAIRING_REJECTED'},'denied'],
  [{ok:true,site:{key:'b'.repeat(64)}},'reconnect'],
  [{ok:false,site:{key:site.siteKey}},'unavailable'],
  [{ok:true,site:{key:site.siteKey,label:'École'}},'connected'],
  [null,'unavailable'],
 ] as const){
  const f=fixture(),result=probeBridge(f.runtime,site.siteOrigin,'http://127.0.0.1:7456',250,'dev.pixflow.bridge',site);
  f.port.onMessage.emit({id:'enroll',type:'enrolled'});
  f.port.onMessage.emit({id:'popup-health',type:'headers',status:200});
  const bytes=Buffer.from(body?JSON.stringify(body):'{"incomplete":');
  for(const part of [bytes.subarray(0,7),bytes.subarray(7)]){
   f.port.onMessage.emit({id:'popup-health',type:'chunk',data:part.toString('base64')});
  }
  f.port.onMessage.emit({id:'popup-health',type:'end'});
  assert.equal(await result,expected);
  assert.equal(f.port.sent[1].headers['x-pixflow-site-key'],site.siteKey);
  assert.equal(f.port.sent[1].url,'http://127.0.0.1:7456/api/health?access=1');
  assert.deepEqual(f.port.sent.map(m=>m.type),['enroll','request','ack','ack']);
 }
});
test('reports connected only after a completed successful read-only native probe',async()=>{
 const f=fixture(),result=probeBridge(f.runtime,'https://example.test','http://127.0.0.1:17467');
 assert.equal(f.port.sent[0].method,'GET');assert.equal(f.port.sent[0].url,'http://127.0.0.1:17467/api/health');
 f.port.onMessage.emit({id:'popup-health',type:'headers',status:200});f.port.onMessage.emit({id:'popup-health',type:'chunk',data:btoa('{"ok":true}')});
 assert.equal(f.port.sent[1].type,'ack');f.port.onMessage.emit({id:'popup-health',type:'end'});
 assert.equal(await result,'connected');assert.equal(f.port.closed,true);
});
test('distinguishes host setup, refusal, unreachable Bridge and timeout without retrying',async()=>{
 for(const [kind,expected] of [['missing','missing-host'],['denied','denied'],['error','unavailable'],['timeout','timeout']] as const){
  const f=fixture(),result=probeBridge(f.runtime,'https://example.test','http://127.0.0.1:17467',10);
  if(kind==='missing'){f.runtime.lastError={message:'Specified native messaging host not found.'};f.port.onDisconnect.emit();}
  if(kind==='denied'){f.port.onMessage.emit({id:'popup-health',type:'headers',status:403});f.port.onMessage.emit({id:'popup-health',type:'end'});}
  if(kind==='error')f.port.onMessage.emit({id:'popup-health',type:'error'});
  assert.equal(await result,expected);assert.equal(f.port.sent.length,1);assert.equal(f.port.closed,true);
 }
});

test('enrolls the selected approved site on the health probe port when another site is active',async()=>{
 const f=fixture();
 const site={siteKey:'a'.repeat(64),siteOrigin:'https://example.test',siteUrl:'https://example.test',siteLabel:'QA'};
 const result=probeBridge(f.runtime,site.siteOrigin,'http://127.0.0.1:17467',100,'dev.pixflow.bridge',site);
 const first=f.port.sent[0];
 if(first.type==='enroll') {
  f.port.onMessage.emit({id:'enroll',type:'enrolled'});
  assert.equal(f.port.sent[1].id,'popup-health');
  f.port.onMessage.emit({id:'popup-health',type:'headers',status:200});
  f.port.onMessage.emit({id:'popup-health',type:'chunk',data:btoa(JSON.stringify({ok:true,site:{key:site.siteKey}}))});
  f.port.onMessage.emit({id:'popup-health',type:'end'});
 } else f.port.onMessage.emit({id:'popup-health',type:'error',error:'Native adapter rejected the site'});
 assert.equal(await result,'connected');
 assert.deepEqual(first,{id:'enroll',type:'enroll',site,userApproved:false});
 assert.equal(f.port.closed,true);
});

test('does not probe a different origin or continue after enrollment failure or timeout',async()=>{
 const site={siteKey:'a'.repeat(64),siteOrigin:'https://example.test',siteUrl:'https://example.test',siteLabel:'QA'};
 const mismatch=fixture();
 assert.equal(await probeBridge(mismatch.runtime,'https://foreign.test','http://127.0.0.1:17467',10,'dev.pixflow.bridge',site),'denied');
 assert.equal(mismatch.port.sent.length,0);
 for(const kind of ['error','timeout'] as const){
  const f=fixture(),result=probeBridge(f.runtime,site.siteOrigin,'http://127.0.0.1:17467',10,'dev.pixflow.bridge',site);
  if(kind==='error')f.port.onMessage.emit({id:'enroll',type:'error'});
  assert.equal(await result,kind==='error'?'unavailable':'timeout');
  f.port.onMessage.emit({id:'enroll',type:'enrolled'});
  assert.equal(f.port.sent.length,1);assert.equal(f.port.closed,true);
 }
});
