"""Display geography for upbyeon rows. Issuing-agency codes stay unchanged."""
import json
import re
from pathlib import Path

_PREFIXES = json.loads((Path(__file__).resolve().parents[1] / "lib" / "upbyeon-region-prefixes.json").read_text(encoding="utf-8"))

def region_name(addr):
    if not isinstance(addr, str):
        return "지역 미확인"
    parts = addr.split()
    label = _PREFIXES.get(parts[0]) if parts else None
    if not label:
        return "지역 미확인"
    if label == "세종":
        return label
    if len(parts) > 1 and re.fullmatch(r"[가-힣]+[시군구]", parts[1]):
        return f"{label} {parts[1]}"
    return "지역 미확인"

def normalize_regions(brands):
    """Only update derived labels, including rows retained across partial scans."""
    for brand in brands.values():
        for row in brand.get("upbyeon", []):
            row["region_name"] = region_name(row.get("addr"))
    return brands
