import prefixes from './upbyeon-region-prefixes.json' with { type: 'json' };

// Geographic label comes from the permit address, never the issuing-agency code.
export function regionName(addr) {
  if (typeof addr !== 'string') return '지역 미확인';
  const [province, municipality] = addr.trim().split(/\s+/);
  const label = Object.hasOwn(prefixes, province) ? prefixes[province] : null;
  if (!label) return '지역 미확인';
  if (label === '세종') return label;
  return municipality && /^[가-힣]+[시군구]$/.test(municipality)
    ? label + ' ' + municipality : '지역 미확인';
}

export function normalizeUpbyeonRegion(row) {
  return { ...row, region_name: regionName(row.addr) };
}
