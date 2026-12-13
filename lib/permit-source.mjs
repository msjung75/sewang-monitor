// 행안부 지방행정 인허가 데이터(data.go.kr) 신규/폐업/변경 조회 프록시
// 일반음식점 / 휴게음식점 / 단란주점 / 유흥주점 인허가 조회
// 데이터는 매일 갱신, 2일 전 기준 현행화
// 파라미터:
//   - days(기본7) 또는 from/to(YYYYMMDD, to는 미만조건)
//   - region: seoul / gyeonggi / metro / all 등
//   - type: ilban / hyuge / danran / yuheung / all
//   - dateField: permit(default, 인허가일) | closed(폐업일) | modified(데이터 갱신일 - 상호변경 등)
//   - maxPages: 페이지 수 (default 5, max 50)
//   - status: open(default) | closed | all

const SERVICES = {
  ilban:   { base: 'general_restaurants', label: '일반음식점' },
  hyuge:   { base: 'rest_cafes',          label: '휴게음식점' },
  danran:  { base: 'singing_bars',        label: '단란주점' },
  yuheung: { base: 'entertainment_bars',  label: '유흥주점' },
};

const REGION_PREFIX = {
  seoul:    ['서울특별시'],
  busan:    ['부산광역시'],
  daegu:    ['대구광역시'],
  incheon:  ['인천광역시'],
  gwangju:  ['광주광역시', '전남광주통합특별시', '광주특별시'],
  daejeon:  ['대전광역시'],
  ulsan:    ['울산광역시'],
  sejong:   ['세종특별자치시'],
  gyeonggi: ['경기도'],
  gangwon:  ['강원특별자치도'],
  chungbuk: ['충청북도'],
  chungnam: ['충청남도'],
  jeonbuk:  ['전북특별자치도'],
  jeonnam:  ['전라남도', '전남광주통합특별시', '광주특별시'],
  gyeongbuk:['경상북도'],
  gyeongnam:['경상남도'],
  jeju:     ['제주특별자치도'],
  metro:    ['서울특별시', '경기도', '인천광역시'],
  all: [
    '서울특별시','경기도','부산광역시','대구광역시','인천광역시','광주광역시',
    '대전광역시','울산광역시','세종특별자치시','강원특별자치도','충청북도',
    '전남광주통합특별시','광주특별시',
    '충청남도','전북특별자치도','전라남도','경상북도','경상남도','제주특별자치도',
  ],
};

// v17.16: dateField=modified 시 사용할 컬럼명 (행안부 데이터 갱신일자)
const DATE_COLS = {
  permit:   'LCPMT_YMD',
  closed:   'CLSBIZ_YMD',
  modified: 'LAST_MDFCN_PNT',
};

export async function collectPermits(query, key, {fetcher=fetch,wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))}={}) {
  if (!key) throw new Error('government_key_missing');
  // The portal provides both encoded and decoded credentials. Encode exactly
  // once when URLSearchParams builds each request (CI and Vercel may differ).
  try { key=decodeURIComponent(String(key).trim()); }
  catch { throw new Error('government_key_invalid'); }

  const { days = '7', region = 'metro', type = 'all', from = '', to = '', status: statusFilter = 'open', dateField = 'permit' } = query;
  const maxPages = Math.min(Math.max(parseInt(query.maxPages || '5', 10)||5,1), 50);
  const colOverride = String(query.col || '').replace(/[^A-Za-z0-9_]/g, '');  // 진단용 컬럼 오버라이드
  const debug = query.debug === '1';
  const datefmt = query.datefmt || (dateField === 'permit' ? 'plain' : 'dash');  // v18: CLSBIZ_YMD/LASTMODTS는 대시 포맷

  if (!DATE_COLS[dateField]) {
    throw Object.assign(new Error('invalid_date_field'),{status:400});
  }

  let since, until = '';
  if (/^\d{8}$/.test(from)) {
    since = from;
    if (/^\d{8}$/.test(to)) until = to;
  } else {
    const d = new Date(Date.now() + 9 * 3600 * 1000);
    d.setUTCDate(d.getUTCDate() - Math.min(parseInt(days, 10) || 7, 365));
    since = d.toISOString().slice(0, 10).replace(/-/g, '');
  }

  const types = type === 'all'
    ? Object.keys(SERVICES)
    : String(type).split(',').filter(t => SERVICES[t]);
  if (!types.length) throw Object.assign(new Error('invalid_type'),{status:400});
  const prefixes = REGION_PREFIX[region] || REGION_PREFIX.metro;

  const jobs = [];
  for (const t of types) for (const p of prefixes) jobs.push(fetchService(t, p, since, until, key, maxPages, dateField, datefmt, colOverride, debug, fetcher, wait));

  try {
    const results = await Promise.all(jobs);
    const seen = new Set();
    let capped = false;
    results.forEach(r => { if (r.capped) capped = true; });
    const items = results.map(r => r.items).flat()
      .filter(it => {
        if (!it.id || seen.has(it.id)) return false;
        seen.add(it.id);
        return true;
      })
      .filter(it => {
        const st = it.status || '';
        const isClosed = /폐업|취소|말소|중지|휴업/.test(st);
        if (statusFilter === 'all') return true;
        if (statusFilter === 'closed') return isClosed;
        return !isClosed;
      });

    // v17.16: dateField에 따라 다른 컬럼으로 정렬
    const sortKey = dateField === 'modified' ? 'modifiedDate' : (dateField === 'closed' ? 'closedDate' : 'permitDate');
    items.sort((a, b) => (b[sortKey] || '').localeCompare(a[sortKey] || ''));

    const out = { since, until, dateField, count: items.length, capped, items };
    if (debug) {
      const dbg = results.find(r => r.rawKeys) || {};
      out.usedCol = colOverride || DATE_COLS[dateField];
      out.rawKeys = dbg.rawKeys || null;
      out.rawSample = dbg.rawSample || null;
      out.items = items.slice(0, 3);
    }
    return out;
  } catch (e) {
    throw e;
  }
}

async function readGovernmentJson(url,fetcher,wait){
  for(let attempt=0;attempt<3;attempt++){
    try{
      const r=await fetcher(url,{headers:{Accept:'application/json'},signal:AbortSignal.timeout(45000)});
      if(!r.ok){
        const status=Number(r.status)||502;
        const error=new Error('upstream_http_'+status);
        // 429 = data.go.kr daily traffic quota exhausted. Retrying only burns
        // more calls and cannot succeed until the quota resets (00:00 KST).
        error.permanent=status>=400 && status<500 && status!==408;
        throw error;
      }
      const raw=await r.text();
      try{return JSON.parse(raw);}catch{throw new Error('upstream_invalid_json');}
    }catch(error){
      const reason=/^upstream_(http_\d{3}|invalid_json|invalid_response|timeout|connection_failed|dns_failed|tls_failed)$/.test(error.message)?error.message
        : ['TimeoutError','AbortError'].includes(error.name)?'upstream_timeout':'upstream_request_failed';
      if(error.permanent || attempt===2)throw new Error(reason);
      await wait(1000*(attempt+1));
    }
  }
}

async function fetchService(typeKey, addrPrefix, since, until, key, maxPages, dateField, datefmt, colOverride, debug, fetcher, wait) {
  const svc = SERVICES[typeKey];
  const all = [];
  let capped = false;
  const dateCol = colOverride || DATE_COLS[dateField];
  let rawKeys = null, rawSample = null;
  const fmtD = d => (datefmt === 'dash' && /^\d{8}$/.test(d)) ? d.slice(0,4)+'-'+d.slice(4,6)+'-'+d.slice(6,8) : d;

  for (let page = 1; page <= maxPages; page++) {
    const qs = new URLSearchParams({
      serviceKey: key,
      pageNo: String(page),
      numOfRows: '100',
      returnType: 'json',
    });
    qs.append(`cond[${dateCol}::GTE]`, fmtD(since));
    if (until) qs.append(`cond[${dateCol}::LT]`, fmtD(until) + (dateField === 'modified' ? ' 00:00:00' : ''));
    if (addrPrefix) qs.append('cond[ROAD_NM_ADDR::LIKE]', addrPrefix);
    const url = `https://apis.data.go.kr/1741000/${svc.base}/info?${qs.toString()}`;

    const data=await readGovernmentJson(url,fetcher,wait);

    const body = data && data.response && data.response.body;
    const code=data?.response?.header?.resultCode;
    if ((code!=null && !['00','0'].includes(String(code))) || !body || body.totalCount==null || !Number.isFinite(Number(body.totalCount))) throw new Error('upstream_invalid_response');
    // The provider may represent an empty result as {}, "", null, or [].
    // Known empty wrappers are empty; a nonempty malformed object still fails
    // the expected-page-length check below.
    let arr = body.items && typeof body.items === 'object' && Object.hasOwn(body.items, 'item')
      ? body.items.item ?? [] : body.items ?? [];
    if (arr && typeof arr === 'object' && !Array.isArray(arr) && !Object.keys(arr).length) arr = [];
    if (!Array.isArray(arr)) arr = arr ? [arr] : [];
    const expected=Math.min(100,Math.max(0,Number(body.totalCount)-(page-1)*100));
    if(arr.length!==expected)throw new Error('upstream_incomplete_page');

    if (debug && !rawKeys && arr.length) { rawKeys = Object.keys(arr[0]); rawSample = arr[0]; }
    for (const it of arr) {
      const pd = String(it.LCPMT_YMD || '').replace(/[^0-9]/g, '').slice(0, 8);
      const cd = String(it.CLSBIZ_YMD || '').replace(/[^0-9]/g, '').slice(0, 8);
      // v17.16: LASTMODTS는 보통 YYYYMMDDHHMMSS 또는 YYYY-MM-DD 형태
      const md = String(it.LAST_MDFCN_PNT || it.DAT_UPDT_PNT || it.LASTMODTS || '').replace(/[^0-9]/g, '').slice(0, 8);
      const updSe = it.DAT_UPDT_SE || '';  // I=신규, U=수정(상호변경·승계 등)
      all.push({
        id: it.MNG_NO || ((it.BPLC_NM || '') + pd),
        name: it.BPLC_NM || '',
        type: typeKey,
        typeLabel: svc.label,
        upte: it.SNTTN_BZSTAT_NM || '',
        permitDate: pd,
        closedDate: cd,
        modifiedDate: md, // 최종수정시점(LAST_MDFCN_PNT)
        updateSe: updSe, // I=신규 / U=변경(승계·상호변경)
        status: it.DTL_SALS_STTS_NM || it.SALS_STTS_NM || '',
        addr: it.ROAD_NM_ADDR || it.LOTNO_ADDR || '',
        tel: it.TELNO || '',
        area: it.FCLT_TOTAL_SCL || '',
      });
    }

    const total = Number(body.totalCount || 0);
    if (page * 100 >= total || arr.length < 100) break;
    if (page === maxPages && total > maxPages * 100) capped = true;
  }
  return { items: all, capped, rawKeys, rawSample };
}
