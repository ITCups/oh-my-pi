import assert from 'node:assert/strict';
import {mkdtemp, mkdir, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
const [source, output] = Bun.argv.slice(2);
if (!source || !output) throw new Error('Expected isolated source root and output JSON');
const workspace=await mkdtemp(join(tmpdir(),'native-attempt-proof-'));
const priorProfile=process.env.PI_CODING_AGENT_DIR;
process.env.PI_CODING_AGENT_DIR=join(workspace,'profile');
await mkdir(process.env.PI_CODING_AGENT_DIR,{recursive:true});
// Modules are selected from the explicitly prepared source copy, never the installed CLI.
const {Agent}=await import(join(source,'node_modules/@oh-my-pi/pi-agent-core/src/agent.ts'));
const {AssistantMessageEventStream}=await import(join(source,'packages/ai/src/utils/event-stream.ts'));
const {streamSimple}=await import(join(source,'packages/ai/src/stream.ts'));
const {AgentSession}=await import(join(source,'packages/coding-agent/src/session/agent-session.ts'));
const {AuthStorage}=await import(join(source,'packages/coding-agent/src/session/auth-storage.ts'));
const {SessionManager}=await import(join(source,'packages/coding-agent/src/session/session-manager.ts'));
const {Settings}=await import(join(source,'packages/coding-agent/src/config/settings.ts'));
const {ModelRegistry}=await import(join(source,'packages/coding-agent/src/config/model-registry.ts'));
const {sharedSkillDescriptionStore}=await import(join(source,'packages/coding-agent/src/extensibility/skill-descriptions.ts'));
const {buildModel}=await import(join(source,'node_modules/@oh-my-pi/pi-catalog/src/build.ts'));
type Usage={input:number;output:number;cacheRead:number;cacheWrite:number;totalTokens:number;cost:{input:number;output:number;cacheRead:number;cacheWrite:number;total:number}};
type Message={role:'assistant';api:string;provider:string;model:string;timestamp:number;content:{type:'text';text:string}[];usage:Usage;stopReason:'stop'|'error'|'aborted';responseId?:string;nativeRequestAttemptId?:string;errorMessage?:string;errorId?:number};
type Entry={id:string;type:string;timestamp:string;message?:Message};
type Event={type:string;message?:Message};
type Mode='success'|'http'|'error'|'partial-error'|'throw'|'abort'|'preflight';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const sharedError=new Error('shared deterministic provider failure');
let sequence=0;
async function run(modes:Mode[], shared=false, baseUrl='http://127.0.0.1:1/v1'){
 const instance=++sequence;const directory=join(workspace,'session-'+instance);await mkdir(directory);
 const auth=await AuthStorage.create(':memory:');
 const manager=SessionManager.create(directory,join(directory,'sessions'));
 const model=buildModel({id:'fixture',name:'Fixture',provider:'fixture',api:'openai-completions',baseUrl,reasoning:false,input:['text'],cost:{input:0,output:0,cacheRead:0,cacheWrite:0},contextWindow:8192,maxTokens:256});
 const callbacks:Message[]=[];let calls=0;let mode:Mode='success';let ready=Promise.withResolvers<void>();
 const streamFn=(calledModel:unknown,context:unknown,options:unknown)=>{
  calls++;ready.resolve();
  if(mode==='http')return streamSimple(calledModel,context,options);
  if(mode==='throw') throw shared?sharedError:new Error('deterministic pre-stream failure');
  const stream=new AssistantMessageEventStream();
  if(mode==='abort') return stream;
  const failed=mode==='error'||mode==='partial-error';
  const message:Message={role:'assistant',api:'openai-completions',provider:'fixture',model:'fixture',timestamp:1795332000000,content:[],usage:{input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}},stopReason:failed?'error':'stop',nativeRequestAttemptId:'untrusted-provider-value'};
  if(mode==='success'){message.content=[{type:'text',text:'fixture'}];message.responseId='upstream-fixture-'+instance+'-'+calls;message.usage={...message.usage,input:12,output:3,totalTokens:15};}
  else {message.errorId=135168;message.errorMessage='fixture stream failure';if(mode==='partial-error')message.content=[{type:'text',text:'partial fixture'}];}
  queueMicrotask(()=>{stream.push({type:'start',partial:message});stream.push(failed?{type:'error',reason:'error',error:message}:{type:'done',reason:'stop',message});});
  return stream;
 };
 const agent=new Agent({initialState:{model,systemPrompt:['Isolated attempt proof.'],tools:[]},streamFn,getApiKey:()=>{if(mode==='preflight')throw new Error('fixture credential preparation');return 'fixture-only';}});
 const session=new AgentSession({agent,sessionManager:manager,settings:Settings.isolated({'compaction.enabled':false}),modelRegistry:new ModelRegistry(auth,undefined,{cacheDbPath:':memory:'})});
 session.setAutoRetryEnabled(false);
 session.subscribe((event:Event)=>{if(event.type==='message_end'&&event.message?.role==='assistant')callbacks.push(structuredClone(event.message));});
 try{
  for(const nextMode of modes){
   mode=nextMode;ready=Promise.withResolvers<void>();
   const request=agent.prompt('Run isolated '+nextMode+' fixture.');
   if(mode==='abort'){await ready.promise;agent.abort();}
   await request;await session.settleInFlightMessagePersistence();
  }
  const entries:Entry[]=manager.getEntries();
  const persisted=entries.filter((entry):entry is Entry&{message:Message}=>entry.type==='message'&&entry.message?.role==='assistant');
  assert.equal(callbacks.length,modes.length);
  for(let i=0;i<callbacks.length;i++){
   const callback=callbacks[i];
   const saved=callback.nativeRequestAttemptId
    ? persisted.find(entry=>entry.message.nativeRequestAttemptId===callback.nativeRequestAttemptId)?.message
    : persisted.find(entry=>entry.message.nativeRequestAttemptId===undefined)?.message;
   if(saved){
    assert.deepEqual(saved.usage,callback.usage,'Instrumentation must not modify counters');
   }else{
    assert.equal(callback.stopReason,'error','Native history may omit empty failures, never successful/aborted messages');
   }
   if(modes[i]==='preflight')assert.equal(callback.nativeRequestAttemptId,undefined,'No provider invocation must not acquire an attempt ID');
   else assert.match(callback.nativeRequestAttemptId??'',uuid,'Each actual invocation must have a native UUID');
  }
  const ids=callbacks.flatMap(message=>message.nativeRequestAttemptId?[message.nativeRequestAttemptId]:[]);
  assert.equal(calls,modes.filter(mode=>mode!=='preflight').length,'Preflight must not invoke a provider; retries must invoke exactly once each');
  assert.equal(new Set(ids).size,ids.length,'Retries must mint fresh native invocation identities');
  return {modes,calls,sessionId:session.sessionId,callbacks:callbacks.map(message=>({provider:message.provider,model:message.model,timestamp:message.timestamp,stopReason:message.stopReason,responseId:message.responseId,nativeRequestAttemptId:message.nativeRequestAttemptId,usage:message.usage})),entries:persisted.map(entry=>({id:entry.id,type:entry.type,timestamp:entry.timestamp,message:{role:entry.message.role,provider:entry.message.provider,model:entry.message.model,timestamp:entry.message.timestamp,responseId:entry.message.responseId,nativeRequestAttemptId:entry.message.nativeRequestAttemptId,usage:entry.message.usage}}))};
 }finally{await session.dispose();await manager.close();auth.close();}
}
try{
 const cases=[];
 cases.push(await run(['success']));
 cases.push(await run(['error','success']));
 cases.push(await run(['partial-error']));
 cases.push(await run(['throw']));
 cases.push(await run(['abort']));
 cases.push(await run(['preflight']));
 const concurrent=await Promise.all([run(['throw'],true),run(['throw'],true)]);
 assert.notEqual(concurrent[0].callbacks[0].nativeRequestAttemptId,concurrent[1].callbacks[0].nativeRequestAttemptId,'Concurrent failures sharing an Error object must never share an attempt');
 cases.push(...concurrent);
 let httpRequests=0;
 const provider=Bun.serve({hostname:'127.0.0.1',port:0,async fetch(request){
  await request.json();httpRequests++;
  const base={id:'loopback-response-'+httpRequests,object:'chat.completion.chunk',created:Math.floor(Date.now()/1000),model:'fixture'};
  const chunks=[{...base,choices:[{index:0,delta:{role:'assistant',content:'loopback fixture'},finish_reason:null}]},
   {...base,choices:[{index:0,delta:{},finish_reason:'stop'}]},
   {...base,choices:[],usage:{prompt_tokens:12,completion_tokens:3,total_tokens:15,prompt_tokens_details:{cached_tokens:2}}}];
  return new Response(chunks.map(chunk=>'data: '+JSON.stringify(chunk)+'\n\n').join('')+'data: [DONE]\n\n',{headers:{'Content-Type':'text/event-stream'}});
 }});
 try{
  const http=await run(['http'],false,`http://127.0.0.1:${provider.port}/v1`);
  assert.equal(httpRequests,1);assert.equal(http.callbacks[0].stopReason,'stop');
  assert.equal(http.callbacks[0].responseId,'loopback-response-1');
  assert.equal(http.callbacks[0].usage.totalTokens,15);cases.push(http);
 }finally{await provider.stop(true);}
 await writeFile(output,JSON.stringify({passed:true,scope:'native_stream_invocation',cases,external_model_requests:0},null,2));
 console.log(JSON.stringify({passed:true,cases:cases.length,callback_count:cases.reduce((n,row)=>n+row.callbacks.length,0),retry_ids_distinct:true,shared_error_isolated:true,external_model_requests:0}));
}finally{
 await sharedSkillDescriptionStore()?.close();
 if(priorProfile===undefined)delete process.env.PI_CODING_AGENT_DIR;else process.env.PI_CODING_AGENT_DIR=priorProfile;
 await rm(workspace,{recursive:true,force:true,maxRetries:5,retryDelay:50});
}
