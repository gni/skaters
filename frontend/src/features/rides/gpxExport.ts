import type { FreeRide } from '@/shared/api/contracts';
import { MAX_RIDE_TIMESTAMP_MS, MAX_TRACK_POINTS } from '../../shared/utils/rideLimits.ts';

/** XML 1.0 permits neither isolated surrogates nor arbitrary control characters. */
function escapeXml(value: string): string {
    return Array.from(value, char => {
        const code = char.codePointAt(0)!;
        return code === 9 || code === 10 || code === 13 ||
            (code >= 32 && code <= 0xd7ff) || (code >= 0xe000 && code <= 0xfffd) ||
            (code >= 0x10000 && code <= 0x10ffff) ? char : '\ufffd';
    }).join('').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

function decimal(value: number): string {
    // GPX coordinates are XML decimals, which cannot use exponent notation.
    return value.toFixed(12).replace(/\.?0+$/, '');
}

export function createRideGpx(ride: FreeRide, accountId: number): { content: string; filename: string } {
    if (!Number.isSafeInteger(accountId) || accountId <= 0 || ride.user_id !== accountId || !Number.isSafeInteger(ride.id) || ride.id <= 0) {
        throw new Error('Invalid ride ownership');
    }
    const start = Date.parse(ride.start_time);
    const end = Date.parse(ride.end_time);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start || end > MAX_RIDE_TIMESTAMP_MS ||
        !Array.isArray(ride.path_data) || ride.path_data.length < 2 || ride.path_data.length > MAX_TRACK_POINTS) {
        throw new Error('Invalid ride track');
    }
    let previous = -1;
    const points = ride.path_data.map(point => {
        if (!Array.isArray(point) || point.length !== 3) throw new Error('Invalid ride point');
        const [latitude, longitude, timestamp] = point;
        if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90 || !Number.isFinite(longitude) || longitude < -180 || longitude > 180 ||
            !Number.isSafeInteger(timestamp) || timestamp <= previous || timestamp < 0 || timestamp > MAX_RIDE_TIMESTAMP_MS || timestamp < start - 15000 || timestamp > end + 15000) {
            throw new Error('Invalid ride point');
        }
        previous = timestamp;
        // GPX 1.1 uses [-180, 180) for longitude; both meridians coincide.
        const lon = Number(longitude.toFixed(12)) === 180 ? -180 : longitude;
        return `      <trkpt lat="${decimal(latitude)}" lon="${decimal(lon)}"><time>${new Date(timestamp).toISOString()}</time></trkpt>`;
    });
    const title = ride.title === null ? '' : escapeXml(ride.title);
    return {
        filename: `skaters-ride-${new Date(start).toISOString().slice(0, 10)}-${ride.id}.gpx`,
        content: ['<?xml version="1.0" encoding="UTF-8"?>', '<gpx version="1.1" creator="Skaters" xmlns="http://www.topografix.com/GPX/1/1">', '  <trk>', ...(title ? [`    <name>${title}</name>`] : []), '    <trkseg>', ...points, '    </trkseg>', '  </trk>', '</gpx>', ''].join('\n'),
    };
}
