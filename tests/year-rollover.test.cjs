// 2027-01-02: 연도 전환 회귀 테스트 — 인허가 연도별 저장·집계 분리
const test=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs');const os=require('node:os');const path=require('node:path');const {spawnSync}=require('node:child_process');

test('permits are stored and aggregated per permit year across a year boundary',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'sewang-rollover-'));
 try{
  fs.mkdirSync(path.join(root,'data/ytd_2026'),{recursive:true});fs.mkdirSync(path.join(root,'scripts'));fs.mkdirSync(path.join(root,'bin'));
  const keep={month:'202612',at:'prev',count:1,open_count:1,closed_count:0,stores:[{id:'old-dec',name:'기존 주막',permitDate:'20261201',status:'영업',addr:'서울특별시 강동구'}]};
  fs.writeFileSync(path.join(root,'data/ytd_2026/202612.json'),JSON.stringify(keep));
  fs.copyFileSync('scripts/permit_client.py',path.join(root,'scripts/permit_client.py'));
  fs.writeFileSync(path.join(root,'bin/sleep'),'#!/bin/sh\nexit 0\n',{mode:0o755});
  fs.writeFileSync(path.join(root,'bin/node'),`#!/usr/bin/env python3
import sys,json,urllib.parse
region=urllib.parse.parse_qs(sys.argv[-1])['region'][0]
day={'seoul':'20261231','busan':'20270102'}.get(region)
rows=[{'id':region,'name':'가상 주막 '+region,'permitDate':day,'status':'영업','addr':'서울특별시 강동구'}] if day else []
print(json.dumps({'items':rows,'count':len(rows),'capped':False}))
`,{mode:0o755});
  const env={...process.env,PATH:path.join(root,'bin')+':'+process.env.PATH,FROM_DATE:'20261203',TO_DATE:'20270103'};
  const fetched=spawnSync('bash',[path.resolve('scripts/fetch-ytd-range.sh')],{cwd:root,env,encoding:'utf8'});
  assert.equal(fetched.status,0,fetched.stderr);
  const read=f=>JSON.parse(fs.readFileSync(path.join(root,f),'utf8'));
  assert.deepEqual(read('data/ytd_2026/202612.json').stores.map(s=>s.id).sort(),['old-dec','seoul']);
  assert.deepEqual(read('data/ytd_2027/202701.json').stores.map(s=>s.id),['busan']);
  assert.equal(fs.existsSync(path.join(root,'data/ytd_2026/202701.json')),false);

  const aggregated=spawnSync('python3',[path.resolve('scripts/aggregate-ytd.py')],{cwd:root,env:{...process.env,FROM_DATE:'20261203',TO_DATE:'20270103'},encoding:'utf8'});
  assert.equal(aggregated.status,0,aggregated.stderr);
  const y26=read('data/ytd_2026_summary.json'),y27=read('data/ytd_2027_summary.json');
  assert.equal(y26.year,'2026');assert.deepEqual(y26.months_loaded,['202612']);assert.equal(y26.total_raw,2);
  assert.equal(y27.year,'2027');assert.deepEqual(y27.months_loaded,['202701']);assert.equal(y27.total_raw,1);

  // 자료가 없는 연도는 요약 파일을 만들지 않는다
  const empty=spawnSync('python3',[path.resolve('scripts/aggregate-ytd.py'),'2028'],{cwd:root,encoding:'utf8'});
  assert.equal(empty.status,0,empty.stderr);assert.equal(fs.existsSync(path.join(root,'data/ytd_2028_summary.json')),false);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
