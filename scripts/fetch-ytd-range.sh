#!/usr/bin/env bash
# YTD 데이터 fetch — status=all (영업+폐업+휴업 모두)
# FROM_DATE / TO_DATE 환경변수 받음 (yyyymmdd)
set -euo pipefail
BASE_URL="${BASE_URL:-https://sewang-monitor.vercel.app}"
FROM_DATE="${FROM_DATE:-$(TZ=Asia/Seoul date -d 'yesterday' +%Y%m%d)}"
TO_DATE="${TO_DATE:-$(TZ=Asia/Seoul date +%Y%m%d)}"
REGIONS=(seoul gyeonggi busan daegu incheon gwangju daejeon ulsan sejong gangwon chungbuk chungnam jeonbuk jeonnam gyeongbuk gyeongnam jeju)

echo "YTD fetch (영업+폐업 통합): $FROM_DATE -> $TO_DATE"
mkdir -p data/tmp
rm -f data/tmp/*.json

source "$(dirname "${BASH_SOURCE[0]}")/collect-regions.sh"
collect_regions "from=$FROM_DATE&to=$TO_DATE&type=all&status=all&maxPages=50" "${REGIONS[@]}"

python3 << PYEOF
import json, glob, datetime, os
from collections import defaultdict

import sys
sys.path.insert(0, 'scripts')
from permit_client import read_complete_regions
regions='seoul gyeonggi busan daegu incheon gwangju daejeon ulsan sejong gangwon chungbuk chungnam jeonbuk jeonnam gyeongbuk gyeongnam jeju'.split()
new_items={it['id']:it for it in read_complete_regions('data/tmp',regions)}
failures=[]

# 월별로 분류
by_month = defaultdict(dict)
for iid, it in new_items.items():
    pd = it.get('permitDate', '')
    if len(pd) >= 6:
        month = pd[:6]
        by_month[month][iid] = it

# 2027-01-02: 연도 전환 — 인허가 연도별 폴더(data/ytd_YYYY/)에 저장. 이전에는 ytd_2026 고정이라
# 2027년 1월 자료가 2026년 폴더·집계에 섞일 수 있었다.
import re
for month, items_dict in by_month.items():
    if not re.match(r'^20\d{2}(0[1-9]|1[0-2])$', month):
        print(f'  skip invalid month {month!r} ({len(items_dict)}건)'); continue
    os.makedirs(f'data/ytd_{month[:4]}', exist_ok=True)
    path = f'data/ytd_{month[:4]}/{month}.json'
    existing = {}
    if os.path.exists(path):
        try:
            existing = {x['id']: x for x in json.load(open(path)).get('stores', []) if x.get('id')}
        except Exception: existing = {}
    existing.update(items_dict)
    stores = list(existing.values())
    stores.sort(key=lambda x: (x.get('permitDate',''), x.get('id','')))
    open_n = sum(1 for s in stores if not any(k in (s.get('status','') or '') for k in ['폐업','취소','말소','중지','휴업']))
    closed_n = len(stores) - open_n
    out = {
        'month': month,
        'at': datetime.datetime.utcnow().isoformat() + 'Z',
        'count': len(stores),
        'open_count': open_n,
        'closed_count': closed_n,
        'stores': stores,
    }
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(out, f, ensure_ascii=False, separators=(',', ':'))
    print(f'  {month}: {len(items_dict)} new → total {len(stores)} (영업 {open_n} / 폐업·휴업 {closed_n})')

print(f'YTD fetch done. failures: {failures}')
PYEOF

rm -rf data/tmp
