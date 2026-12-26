const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {spawnSync}=require('node:child_process');
const response=(items=[],total=items.length)=>({ok:true,text:async()=>JSON.stringify({response:{header:{resultCode:'00'},body:{totalCount:total,items:{item:items}}}})});
test('encoded and decoded government credentials produce the same serviceKey without double encoding',async()=>{
 const {collectPermits}=await import('../lib/permit-source.mjs');
 for(const key of ['fixture+/=','fixture%2B%2F%3D']){
  await collectPermits({region:'seoul',type:'ilban'},key,{fetcher:async url=>{assert.equal(new URL(url).searchParams.get('serviceKey'),'fixture+/=');return response();}});
 }
});
test('government transport, permission, malformed response and partial service failures never become zero results',async()=>{
 const {collectPermits}=await import('../lib/permit-source.mjs');
 for(const fetcher of [async()=>({ok:false,status:403}),async()=>({ok:true,text:async()=>'<error>'}),async()=>({ok:true,text:async()=>JSON.stringify({error:'denied'})}),async()=>response([],1)]){
  await assert.rejects(collectPermits({region:'seoul',type:'ilban'},'fixture',{fetcher,wait:async()=>{}}));
 }
 await assert.rejects(collectPermits({region:'seoul',type:'all'},'fixture',{fetcher:async url=>url.includes('rest_cafes')?{ok:false,status:503}:response(),wait:async()=>{}}));
});
test('temporary government failures retry, while invalid credentials fail without repeated calls',async()=>{
 const {collectPermits}=await import('../lib/permit-source.mjs');let calls=0,waits=0;
 const d=await collectPermits({region:'seoul',type:'ilban'},'fixture',{fetcher:async()=>++calls<3?{ok:false,status:503}:response(),wait:async()=>{waits++;}});
 assert.equal(d.count,0);assert.equal(calls,3);assert.equal(waits,2);
 calls=0;await assert.rejects(collectPermits({region:'seoul',type:'ilban'},'fixture',{fetcher:async()=>{calls++;return {ok:false,status:403};},wait:async()=>{throw Error('unexpected retry');}}));
 assert.equal(calls,1);
});
test('daily quota (HTTP 429) is not retried because it cannot succeed until the quota resets',async()=>{
 const {collectPermits}=await import('../lib/permit-source.mjs');let calls=0;
 await assert.rejects(collectPermits({region:'seoul',type:'ilban'},'fixture',{fetcher:async()=>{calls++;return {ok:false,status:429};},wait:async()=>{throw Error('unexpected retry');}}),/upstream_http_429/);
 assert.equal(calls,1);
});
test('valid empty government results and pagination are distinct from failure',async()=>{
 const {collectPermits}=await import('../lib/permit-source.mjs');
 assert.equal((await collectPermits({region:'seoul',type:'ilban'},'fixture',{fetcher:async()=>response()})).count,0);
 for(const items of [{},'',null,[],{item:null},{item:[]}]){
  const fetcher=async()=>({ok:true,text:async()=>JSON.stringify({response:{body:{totalCount:0,items}}})});
  assert.equal((await collectPermits({region:'seoul',type:'ilban'},'fixture',{fetcher})).count,0);
 }
 await assert.rejects(collectPermits({region:'seoul',type:'ilban'},'fixture',{fetcher:async()=>({ok:true,text:async()=>JSON.stringify({response:{body:{totalCount:1,items:{}}}})})}),/upstream_incomplete_page/);
 const rows=Array.from({length:100},(_,i)=>({MNG_NO:String(i),BPLC_NM:'가상 주막',LCPMT_YMD:'20260901'}));
 const capped=await collectPermits({region:'seoul',type:'ilban',maxPages:'1'},'fixture',{fetcher:async()=>response(rows,101)});
 assert.equal(capped.capped,true);
 let pages=0;const all=await collectPermits({region:'seoul',type:'ilban',maxPages:'2'},'fixture',{fetcher:async()=>++pages===1?response(rows,101):response([{...rows[0],MNG_NO:'100'}],101)});
 assert.equal(all.count,101);assert.equal(all.capped,false);
 await assert.rejects(collectPermits({region:'seoul',type:'ilban'},'fixture',{fetcher:async()=>response(rows.slice(0,10),101)}),/upstream_incomplete_page/);
});
test('CI transport restricts destinations and redirects without exposing request credentials',()=>{
 const script=`
import contextlib, io, json, runpy, urllib.request
scope=runpy.run_path('scripts/government-transport.py')
for url in ['http://apis.data.go.kr/1741000/test?serviceKey=SECRET', 'https://example.com/1741000/test?serviceKey=SECRET', 'https://apis.data.go.kr:444/1741000/test?serviceKey=SECRET']:
 with contextlib.redirect_stdin(io.StringIO(json.dumps({'url':url}))) if hasattr(contextlib,'redirect_stdin') else contextlib.nullcontext():
  import sys
  sys.stdin=io.StringIO(json.dumps({'url':url}))
  try: scope['main'](); raise AssertionError('accepted invalid destination')
  except ValueError as error: assert str(error)=='invalid_target'
assert scope['NoRedirect']().redirect_request(None,None,302,'',{},'https://example.com') is None
`;
 const r=spawnSync('python3',['-c',script],{encoding:'utf8'});
 assert.equal(r.status,0,r.stderr);
});
test('CI transport sends credentials through stdin, sanitizes failures and terminates on timeout',async()=>{
 const {governmentFetch}=await import('../scripts/government-transport.mjs');
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'sewang-transport-'));const previous=process.env.PATH;
 try{
  fs.writeFileSync(path.join(root,'python3'),`#!/usr/bin/env node
const fs=require('fs');
if(process.argv.some(x=>x.includes('SECRET'))) process.exit(2);
let input='';process.stdin.on('data',b=>input+=b);process.stdin.on('end',()=>{
 const url=JSON.parse(input).url;
 if(url.includes('delay')){setTimeout(()=>process.exit(0),60000);return;}
 if(url.includes('failure')){console.log(JSON.stringify({error:'SECRET request URL'}));return;}
 console.log(JSON.stringify({status:200,body:JSON.stringify({keyReceived:new URL(url).searchParams.get('serviceKey')==='SECRET'})}));
});
`,{mode:0o755});
  process.env.PATH=root+':'+previous;
  const r=await governmentFetch('https://apis.data.go.kr/1741000/test?serviceKey=SECRET');
  assert.equal(r.status,200);assert.equal(JSON.parse(await r.text()).keyReceived,true);
  await assert.rejects(governmentFetch('https://apis.data.go.kr/1741000/failure?serviceKey=SECRET'),/^Error: upstream_connection_failed$/);
  const controller=new AbortController();
  const request=governmentFetch('https://apis.data.go.kr/1741000/delay?serviceKey=SECRET',{signal:controller.signal});
  controller.abort();await assert.rejects(request,/upstream_timeout/);
 }finally{process.env.PATH=previous;fs.rmSync(root,{recursive:true,force:true});}
});
function runCollector(script,mode){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'sewang-collector-'));
 fs.mkdirSync(path.join(root,'data/ytd_2026'),{recursive:true});fs.mkdirSync(path.join(root,'scripts'));fs.mkdirSync(path.join(root,'bin'));
 const previous='{"at":"last-success","stores":[{"id":"keep-me"}]}';
 fs.writeFileSync(path.join(root,'data/trend30_all.json'),previous);fs.writeFileSync(path.join(root,'data/ytd_2026/202609.json'),previous);
 fs.copyFileSync('scripts/permit_client.py',path.join(root,'scripts/permit_client.py'));
 fs.writeFileSync(path.join(root,'bin/sleep'),'#!/bin/sh\nexit 0\n',{mode:0o755});
 fs.writeFileSync(path.join(root,'bin/node'),`#!/usr/bin/env python3
import sys,os,json,urllib.parse
q=urllib.parse.parse_qs(sys.argv[-1]);region=q['region'][0]
with open('calls.log','a') as f: f.write(region+'\\n')
calls=open('calls.log').read().splitlines().count(region)
mode=os.environ['TEST_COLLECTION_MODE']
if mode=='capped' and region=='gyeongnam':
 print('collection_page_limit: preserved',file=sys.stderr);sys.exit(1)
failures={'busan':1,'incheon':1,'sejong':1,'gyeongnam':2}
if ((mode=='regional-recovery' and calls<=failures.get(region,0)) or
    (mode=='multiple' and region in ('busan','gyeongnam'))):
 print('upstream_connection_failed: preserved',file=sys.stderr);sys.exit(1)
if (mode=='failure' and region=='busan') or (mode=='transient' and region=='busan' and calls==1):
 print('upstream_timeout: previous data preserved.',file=sys.stderr);sys.exit(1)
if mode=='credential':
 print('upstream_http_403: previous data preserved.',file=sys.stderr);sys.exit(1)
if mode=='quota':
 print('upstream_http_429: previous data preserved.',file=sys.stderr);sys.exit(1)
rows=[] if region=='jeju' else [{'id':region,'name':'가상 주막','permitDate':'20260910','status':'영업'}]
print(json.dumps({'items':rows,'count':len(rows),'capped':False}))
`,{mode:0o755});
 const result=spawnSync('bash',[path.resolve(script)],{cwd:root,env:{...process.env,PATH:path.join(root,'bin')+':'+process.env.PATH,TEST_COLLECTION_MODE:mode,FROM_DATE:'20260901',TO_DATE:'20261001'},encoding:'utf8'});
 return {root,result,previous,close:()=>fs.rmSync(root,{recursive:true,force:true})};
}
test('one failed region fails both scheduled collectors and preserves exact existing snapshots',()=>{
 for(const script of ['scripts/nightly-fetch.sh','scripts/fetch-ytd-range.sh']){
  const run=runCollector(script,'failure');
  try{assert.notEqual(run.result.status,0);for(const file of ['data/trend30_all.json','data/ytd_2026/202609.json'])assert.equal(fs.readFileSync(path.join(run.root,file),'utf8'),run.previous);}finally{run.close();}
 }
});
test('complete region collection publishes valid records, accepting a genuinely empty region',()=>{
 const run=runCollector('scripts/nightly-fetch.sh','success');
 try{assert.equal(run.result.status,0,run.result.stderr);const d=JSON.parse(fs.readFileSync(path.join(run.root,'data/trend30_all.json')));assert.equal(d.count,16);assert.deepEqual(d.failures,[]);}finally{run.close();}
});
test('collectors retry only a transient failed region and reuse complete regions before publishing',()=>{
 for(const script of ['scripts/nightly-fetch.sh','scripts/fetch-ytd-range.sh']){
  const run=runCollector(script,'transient');
  try{
   assert.equal(run.result.status,0,run.result.stderr);
   const calls=fs.readFileSync(path.join(run.root,'calls.log'),'utf8').trim().split('\n');
   assert.equal(calls.filter(x=>x==='busan').length,2);
   assert.equal(calls.filter(x=>x==='seoul').length,1);
   assert.equal(calls.length,18);
   const file=script.includes('nightly-fetch')?'data/trend30_all.json':'data/ytd_2026/202609.json';
   assert.notEqual(fs.readFileSync(path.join(run.root,file),'utf8'),run.previous);
  }finally{run.close();}
 }
});
test('credential rejection stops region collection immediately without retries or snapshot changes',()=>{
 for(const script of ['scripts/nightly-fetch.sh','scripts/fetch-ytd-range.sh']){
  const run=runCollector(script,'credential');
  try{
   assert.notEqual(run.result.status,0);
   assert.deepEqual(fs.readFileSync(path.join(run.root,'calls.log'),'utf8').trim().split('\n'),['seoul']);
   for(const file of ['data/trend30_all.json','data/ytd_2026/202609.json'])assert.equal(fs.readFileSync(path.join(run.root,file),'utf8'),run.previous);
  }finally{run.close();}
 }
});
test('daily quota exhaustion stops region collection immediately without retries or snapshot changes',()=>{
 for(const script of ['scripts/nightly-fetch.sh','scripts/fetch-ytd-range.sh']){
  const run=runCollector(script,'quota');
  try{
   assert.notEqual(run.result.status,0);
   assert.match(run.result.stdout,/daily quota exhausted/);
   assert.deepEqual(fs.readFileSync(path.join(run.root,'calls.log'),'utf8').trim().split('\n'),['seoul']);
   for(const file of ['data/trend30_all.json','data/ytd_2026/202609.json'])assert.equal(fs.readFileSync(path.join(run.root,file),'utf8'),run.previous);
  }finally{run.close();}
 }
});

test('only the last transient failure gets a third attempt before publication',()=>{
 const run=runCollector('scripts/fetch-ytd-range.sh','regional-recovery');
 try{
  assert.equal(run.result.status,0,run.result.stderr);
  const calls=fs.readFileSync(path.join(run.root,'calls.log'),'utf8').trim().split('\n');
  assert.deepEqual(calls.slice(17),['busan','incheon','sejong','gyeongnam','gyeongnam']);
  assert.match(run.result.stdout,/Retrying 1 failed region.*after 60 seconds/);
  const data=JSON.parse(fs.readFileSync(path.join(run.root,'data/ytd_2026/202609.json')));
  assert.equal(data.stores.filter(s=>s.id==='gyeongnam').length,1);
  assert.ok(data.stores.some(s=>s.id==='keep-me'));
 }finally{run.close();}
});

test('multiple failures and page limits stop after two rounds without publishing',()=>{
 for(const [mode,count] of [['multiple',19],['capped',18]]){
  const run=runCollector('scripts/fetch-ytd-range.sh',mode);
  try{
   assert.notEqual(run.result.status,0);
   const calls=fs.readFileSync(path.join(run.root,'calls.log'),'utf8').trim().split('\n');
   assert.equal(calls.length,count);
   assert.equal(fs.readFileSync(path.join(run.root,'data/ytd_2026/202609.json'),'utf8'),run.previous);
  }finally{run.close();}
 }
});

test('YTD splits integrated addresses by district without moving Gyeonggi Gwangju',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'sewang-ytd-'));
 try{
  fs.mkdirSync(path.join(root,'data/ytd_2026'),{recursive:true});
  const stores=['동구','서구','남구','북구','광산구','여수시'].map(d=>'전남광주통합특별시 '+d)
   .concat(['광주특별시 북구','경기도 광주시','경상남도 창원시','전라남도 목포시','광주광역시 동구'])
   .map((addr,i)=>({addr,id:String(i),name:'가상 주막',permitDate:'20261201',status:'영업'}));
  fs.writeFileSync(path.join(root,'data/ytd_2026/202612.json'),JSON.stringify({stores}));
  const result=spawnSync('python3',[path.resolve('scripts/aggregate-ytd.py')],{cwd:root,encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
  const summary=JSON.parse(fs.readFileSync(path.join(root,'data/ytd_2026_summary.json')));
  assert.deepEqual(summary.by_sido,{'광주':7,'전남':2,'경기':1,'경남':1});
  assert.deepEqual(summary.by_month['202612'].by_sido,summary.by_sido);
  assert.equal(summary.total_filtered,stores.length);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('franchise detection returns failure after three failed attempts',()=>{
 const workflow=fs.readFileSync('.github/workflows/nightly-franchise.yml','utf8');
 const body=workflow.split('run: |\n')[1].split('\n      - name:')[0];
 assert.match(body,/python3 scripts\/detect_franchise\.py/);
 for(const status of [0,1]){
  const script='python3(){ echo mock-call; return '+status+'; }\nsleep(){ :; }\n'+body;
  const result=spawnSync('bash',['-c',script],{encoding:'utf8'});
  assert.equal(result.status,status,result.stderr);
  assert.equal(result.stdout.match(/mock-call/g).length,status?3:1);
 }
});
