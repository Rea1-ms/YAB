import type { LogEntry } from '../../shared/api/types';
export const LOG_MAX = 500;
export function combinedLogs(logs: LogEntry[], recovery: LogEntry[]) {
  if (!recovery.length) return logs;
  const rows = [];
  let i = 0;
  for (const row of logs) {
    while (i < recovery.length && recovery[i].t < row.t) rows.push(recovery[i++]);
    rows.push(row);
  }
  return [...rows, ...recovery.slice(i)].slice(-LOG_MAX);
}

export function mergeLogs(previous: LogEntry[], incoming: LogEntry[]): LogEntry[] {
  const seen = new Set<string>();
  return [...previous, ...incoming]
    .filter(({ id }) => {
      if (!id) return true;
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    })
    .slice(-LOG_MAX);
}
