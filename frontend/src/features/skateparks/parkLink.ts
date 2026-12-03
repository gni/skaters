export function parseParkLink(search: string): number | null {
  const values = new URLSearchParams(search).getAll('park');
  if (values.length !== 1 || !/^[1-9][0-9]{0,9}$/.test(values[0])) return null;
  const id = Number(values[0]);
  return id <= 2147483647 ? id : null;
}

export function buildParkShareLink(parkId: number, origin: string): string | null {
  if (!Number.isInteger(parkId) || parkId <= 0 || parkId > 2147483647) return null;
  try {
    const url = new URL(origin);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) return null;
    url.searchParams.set('park', String(parkId));
    return url.href;
  } catch { return null; }
}
