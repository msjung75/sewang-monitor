const {test} = require('node:test');
const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const fs = require('node:fs');

const cases = [
  ['서울특별시 용산구 한강대로40길 9-8, 지하1층', '서울 용산구'],
  ['서울특별시 마포구 광성로 36', '서울 마포구'],
  ['서울특별시 영등포구 국회대로34길 13, 2층', '서울 영등포구'],
  ['서울특별시 송파구 올림픽로32길 18', '서울 송파구'],
  ['경기도 의정부시 시민로132번길 9', '경기 의정부시'],
  ['경기도 평택시 자유로19번길 3', '경기 평택시'],
  ['경기도 김포시 돌문로62번길 13-12', '경기 김포시'],
  ['인천광역시 남동구 예술로 1', '인천 남동구'],
  ['인천광역시 검단구 바리미로 29', '인천 검단구'],
  ['세종특별자치시 한누리대로 1', '세종'],
  ['전남광주통합특별시 광양시 시청로 1', '전남광주통합특별시 광양시'],
  ['전라남도 목포시 시청로 1', '전남 목포시'],
  ['강원도 춘천시 시청길 1', '강원 춘천시'],
  ['서울특별시', '지역 미확인'],
  ['서울특별시 한강대로 1', '지역 미확인'],
  ['미확인시 용산구 1', '지역 미확인'],
  ['', '지역 미확인'], [null, '지역 미확인'],
];

test('address geography fixes labels independently of agency code and preserves all other fields', async () => {
  const {regionName, normalizeUpbyeonRegion} = await import('../lib/upbyeon-region.mjs');
  for (const [address, wanted] of cases) {
    assert.equal(regionName(address), wanted);
    const row = {mng_no:'3020000-101-2020-00001', region_code:'3020000', old_name:'A', new_name:'B',
      addr:address, region_name:'잘못된 지역', lcpmt:'2020-01-01', dat_updt:'2026-12-27', trivial:true,
      reopen_type:'pure_rename', current_state:'영업'};
    assert.deepEqual(normalizeUpbyeonRegion(row), {...row,region_name:wanted});
    assert.equal(row.region_name,'잘못된 지역');
  }
});

test('generator and API agree for fixtures and every persisted upbyeon row; retained rows change label only', async () => {
  const {regionName} = await import('../lib/upbyeon-region.mjs');
  const snapshot = JSON.parse(fs.readFileSync('data/upbyeon_2026.json','utf8'));
  const addresses = cases.map(c => c[0]);
  for (const b of Object.values(snapshot.brands)) {
    for (const row of b.upbyeon || []) {
      addresses.push(row.addr);
      assert.equal(row.region_name, regionName(row.addr), 'persisted label must match address');
    }
  }
  const py = spawnSync('python3',['-c',[
    'import sys, json, copy',
    'sys.path.insert(0,"scripts")',
    'from upbyeon_region import region_name, normalize_regions',
    'addresses = json.load(sys.stdin)',
    'fixture = {"retained":{"upbyeon":[{"addr":"서울특별시 마포구 광성로 36","region_name":"서울 서대문구","mng_no":"3130000-101-2023-01026","trivial":True,"dat_updt":"2026-12-27","region_code":"3130000"}]}}',
    'expected=copy.deepcopy(fixture); expected["retained"]["upbyeon"][0]["region_name"]="서울 마포구"',
    'assert normalize_regions(fixture)==expected',
    'print(json.dumps([region_name(a) for a in addresses],ensure_ascii=False))',
  ].join('\n')],{input:JSON.stringify(addresses),encoding:'utf8'});
  assert.equal(py.status,0,py.stderr);
  assert.deepEqual(JSON.parse(py.stdout),addresses.map(regionName));
});
