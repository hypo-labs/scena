// WebKit probes the first two bytes before it starts media playback.
export function videoRange(value: string | null, size: number) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(value ?? "");
  if (!match || (!match[1] && !match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  if (start > end) return { status: 416, contentRange: `bytes */${size}` } as const;
  return { status: 206, start, end, contentRange: `bytes ${start}-${end}/${size}` } as const;
}
