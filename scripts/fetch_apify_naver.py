#!/usr/bin/env python3
"""Franchise v1 — Apify Naver Map Search 스크레이퍼.

- data/franchise_brands.json 로드 → 브랜드별 30건 조회
- Apify actor: delicious_zebu/naver-map-search-results-scraper
- 결과를 data/franchise_raw.json 에 저장
- APIFY_TOKEN 환경 변수 필요
"""
from __future__ import annotations

import json
import os
import sys
import time
import tempfile
from datetime import datetime
from zoneinfo import ZoneInfo
import urllib.error
import urllib.request

APIFY_TOKEN = os.environ.get("APIFY_TOKEN", "").strip()

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BRANDS_PATH = os.path.join(ROOT, "data", "franchise_brands.json")
OUT_PATH = os.path.join(ROOT, "data", "franchise_raw.json")

ACTOR_ID = "delicious_zebu~naver-map-search-results-scraper"
RESULTS_PER_BRAND = 30
BASE = "https://api.apify.com/v2"


def http(method: str, url: str, body=None, timeout: int = 90):
    data = None
    headers = {"Accept": "application/json", "Authorization": f"Bearer {APIFY_TOKEN}"}
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, method=method, headers=headers)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8"))


def run_actor(query: str):
    url = f"{BASE}/acts/{ACTOR_ID}/run-sync-get-dataset-items?timeout=300"
    payload = {
        "keywords": [query],
        "maxResultsPerKeyword": RESULTS_PER_BRAND,
        "scrapePlaceDetails": False,
    }
    try:
        items = http("POST", url, payload, timeout=320)
    except urllib.error.HTTPError as error:
        # Never turn authentication, quota, or actor failures into empty results.
        # Do not include the request URL/body: they can contain credentials.
        reason = "check APIFY_TOKEN" if error.code in (401, 403) else "check Apify run/quota"
        raise RuntimeError(f"Apify HTTP {error.code}; {reason}; previous snapshot preserved") from None
    except Exception:
        # Retrying a timed-out POST can start a second paid actor run.
        raise RuntimeError("Apify request failed; inspect the actor run before retrying; previous snapshot preserved") from None
    if not isinstance(items, list) or any(not isinstance(item, dict) for item in items):
        raise RuntimeError("Invalid Apify dataset response; previous snapshot preserved")
    return items


def main() -> int:
    if not APIFY_TOKEN:
        print("[franchise] APIFY_TOKEN missing; previous snapshot preserved", file=sys.stderr)
        return 1
    with open(BRANDS_PATH, "r", encoding="utf-8") as f:
        cfg = json.load(f)
    brands = cfg.get("brands", [])
    if not brands or any(not isinstance(b, dict) or not b.get("name") for b in brands):
        raise RuntimeError("Invalid franchise brand configuration; previous snapshot preserved")
    print(f"[franchise] {len(brands)} brands")

    out = {"at": datetime.now(ZoneInfo("Asia/Seoul")).isoformat(timespec="seconds"), "complete": True, "brands": {}}
    total_items = 0
    for b in brands:
        name = b["name"]
        query = b.get("query") or name
        try:
            items = run_actor(query)
        except RuntimeError as error:
            print(f"[franchise] {name}: {error}", file=sys.stderr)
            return 1
        out["brands"][name] = {
            "query": query,
            "count": len(items),
            "items": items,
        }
        total_items += len(items)
        print(f"[franchise] {name}: {len(items)} items")
        time.sleep(1.0)

    os.makedirs(os.path.dirname(OUT_PATH), exist_ok=True)
    temp_path = None
    try:
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=os.path.dirname(OUT_PATH), delete=False) as f:
            temp_path = f.name
            json.dump(out, f, ensure_ascii=False, indent=2)
        os.replace(temp_path, OUT_PATH)
    finally:
        if temp_path and os.path.exists(temp_path):
            os.unlink(temp_path)
    # Pricing (2026): $0.0015/dataset item + $0.00005 actor start (per GB)
    est_credits = total_items * 0.0015 + len(brands) * 0.00005
    print(f"[franchise] wrote {OUT_PATH}, total items={total_items}, est spend≈${est_credits:.4f}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
