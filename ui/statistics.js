// Shared between Linux sampling and the live dashboard. Do not pass device totals to the graph.
export const ratio = (pair) =>
  pair && Number.isFinite(pair[0]) && pair[1] > 0 ? Math.round((pair[0] * 10000) / pair[1]) / 100 : null;
export function samplePoint(m) {
  return {
    at: m.at,
    cpu: m.cpu,
    load: m.loads?.[0] ?? null,
    cores: m.cores,
    mem: ratio(m.memory),
    disk: ratio(m.rootDisk),
    net: m.net,
    io: m.io,
  };
}
export function seriesValues(point, mode, device = '*', cores) {
  if (mode === 'cpu') return [point.cpu, point.mem];
  if (mode === 'load')
    return [Number.isFinite(point.load) ? ratio([point.load, point.cores || cores]) : null, point.disk];
  if (mode === 'iops') return point.io?.[device]?.slice(2, 4) ?? [null, null];
  return point[mode]?.[device]?.slice(0, 2) ?? [null, null];
}
// Preserve local maxima of both channels and the first and last timestamps.
export function thin(data, limit = 480) {
  if (data.length <= limit) return data;
  const step = Math.ceil((data.length - 2) / Math.max(1, Math.floor((limit - 2) / 4))),
    result = [data[0]];
  for (let i = 1; i < data.length - 1; i += step) {
    const end = Math.min(i + step, data.length - 1),
      indices = new Set();
    for (const col of [1, 2]) {
      let low, high;
      for (let j = i; j < end; j++) {
        const value = data[j][col];
        if (!Number.isFinite(value)) continue;
        if (low === undefined || value < data[low][col]) low = j;
        if (high === undefined || value > data[high][col]) high = j;
      }
      if (low !== undefined) {
        indices.add(low);
        indices.add(high);
      }
    }
    if (!indices.size) indices.add(i);
    for (const j of [...indices].sort((a, b) => a - b)) result.push(data[j]);
  }
  result.push(data.at(-1));
  return result;
}
