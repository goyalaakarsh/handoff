/**
 * Fast-to-scan human-readable formatters for durations and token counts.
 */

export function formatDurationMs(ms: number): string {
  const safeMs = Math.max(0, ms);
  const totalSec = safeMs / 1000;
  if (totalSec < 60) {
    return `${totalSec.toFixed(1)}s`;
  }
  const wholeSec = Math.floor(totalSec);
  if (wholeSec < 3600) {
    const mins = Math.floor(wholeSec / 60);
    const secs = wholeSec % 60;
    return secs === 0 ? `${mins}m` : `${mins}m ${secs}s`;
  }
  const hrs = Math.floor(wholeSec / 3600);
  const mins = Math.floor((wholeSec % 3600) / 60);
  return mins === 0 ? `${hrs}h` : `${hrs}h ${mins}m`;
}

export function formatTokens(n: number): string {
  const safe = Math.max(0, n);
  if (safe >= 1_000_000_000) {
    const v = safe / 1_000_000_000;
    return `${v < 10 ? v.toFixed(2) : v.toFixed(1)}B`;
  }
  if (safe >= 1_000_000) {
    const v = safe / 1_000_000;
    return `${v < 10 ? v.toFixed(2) : v.toFixed(1)}M`;
  }
  if (safe >= 1_000) {
    const v = safe / 1_000;
    return `${v < 100 ? v.toFixed(1) : Math.round(v)}k`;
  }
  return String(Math.round(safe));
}
