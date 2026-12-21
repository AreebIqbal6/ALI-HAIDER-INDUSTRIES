// Display formatting, always in factory time (Asia/Karachi).
const make = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Karachi', ...o });
const hourFmt = make({ hour: '2-digit', minute: '2-digit' });
const dayFmt = make({ day: 'numeric', month: 'short' });
const dateFmt = make({ day: 'numeric', month: 'short', year: 'numeric' });
const dateTimeFmt = make({ day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export const formatHour = (iso: string) => hourFmt.format(new Date(iso));
export const formatDay = (iso: string) => dayFmt.format(new Date(iso));
export const formatDate = (iso: string) => dateFmt.format(new Date(iso));
export const formatDateTime = (iso: string) => dateTimeFmt.format(new Date(iso));

export function formatDuration(ms: number): string {
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}

/** yyyy-mm-dd of a moment in factory time, for <input type="date">. */
export const toDateInput = (ms: number) => new Date(ms + 5 * 3_600_000).toISOString().slice(0, 10);

/** Start of a picked factory-time date, but never later than now. */
export const fromDateInput = (value: string, nowMs: number) =>
  value === toDateInput(nowMs) ? new Date(nowMs).toISOString() : new Date(`${value}T00:00:00+05:00`).toISOString();
