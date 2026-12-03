import type { ApiTransport } from '@/shared/platform/contracts';
import type { FreeRide, Profile, Skatepark, User, UserPublic } from '@/shared/api/contracts';
import { RIDES, SKATERS } from './data';
import { parks, parkCountries, sampleParks, searchParks, clusterParks } from './catalog';
import { demoRoute } from './routing';
import { demoLocationViewers, demoLocationRevision, grantDemoLocation, revokeDemoLocation } from './liveLocation';

const binding = '0'.repeat(64);
const accountId = 1;
const profile: Profile = {
  username: 'john_doe', full_name: 'John Doe', country_code: 'FR',
  marker_emoji: null, level: 4, skate_cred: 120,
};
const user: User = {
  id: accountId, email: 'john.doe@example.invalid', is_active: true,
  is_superuser: false, is_youth: false, profile,
};
// The public directory is supplied by the exported snapshot in catalog.ts.
const verifiedParks = () => parks;
const accounts = SKATERS.map((skater, index) => ({
  id: index + 10,
  profile: { username: skater.username, marker_emoji: null, skate_cred: 30 + index * 12 },
  relationship: skater.relationship,
}));
function publicUser(account: typeof accounts[number]): UserPublic {
  return { id: account.id, profile: { ...account.profile } };
}
function daysAgo(days: number): string {
  return new Date(Date.now() - days * 86400000).toISOString();
}
const rides: FreeRide[] = RIDES.map((ride, index) => {
  const end = Date.parse(daysAgo(index * 5 + 2));
  const start = end - ride.durationSeconds * 1000;
  return {
    id: ride.id, user_id: accountId, title: ride.title,
    start_time: new Date(start).toISOString(), end_time: new Date(end).toISOString(),
    duration_seconds: ride.durationSeconds, distance_meters: ride.distanceMeters,
    average_speed_kmh: ride.averageSpeedKmh,
    path_data: ride.path.map(([lat, lng], point): [number, number, number] => [
      lat, lng, Math.round(start + (end - start) * point / (ride.path.length - 1)),
    ]),
  };
});
const favorites = new Set([sampleParks[0], sampleParks[2]].flatMap(park => park ? [park.id] : []));
const checkins = [
  { id: 1, park: sampleParks[0], days: 2 },
  { id: 2, park: sampleParks[0], days: 10 },
  { id: 3, park: sampleParks[1], days: 5 },
  { id: 4, park: sampleParks[2], days: 7 },
].flatMap(({ id, park, days }) => park ? [{ id, stable_id: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`, skatepark_id: park.id, timestamp: daysAgo(days) }] : []);
let nextCheckinId = 5;

type MeetupPin = {
  owner_id: number;
  friend_id: number;
  friend_username: string;
  latitude: number;
  longitude: number;
  expires_at: string;
  skatepark_id: number | null;
  skatepark_name: string | null;
};
const meetupPins: MeetupPin[] = [];
function addMeetup(friendId: number, ownerId: number, latitude: number, longitude: number, minutes: number, parkId: number | null = null) {
  const friend = accounts.find(account => account.id === friendId);
  if (!friend) return;
  meetupPins.push({
    owner_id: ownerId, friend_id: friendId, friend_username: friend.profile.username,
    latitude, longitude, expires_at: new Date(Date.now() + minutes * 60000).toISOString(),
    skatepark_id: parkId, skatepark_name: parks.find(park => park.id === parkId)?.name ?? null,
  });
}
function addParkMeetup(friendId: number, ownerId: number, sampleIndex: number, minutes: number) {
  const park = sampleParks[sampleIndex];
  if (park) addMeetup(friendId, ownerId, park.latitude, park.longitude, minutes, park.id);
}

// Fictional meetup activity at real locations. Derive coordinates from the park catalog.
addParkMeetup(10, accountId, 2, 52);
addParkMeetup(11, 11, 1, 37);
addParkMeetup(12, accountId, 0, 48);
addParkMeetup(12, 12, 0, 48);
addParkMeetup(13, accountId, 2, 23);
addParkMeetup(13, 13, 1, 42);
addParkMeetup(14, 14, 1, 12);
addParkMeetup(15, accountId, 2, 29);
addParkMeetup(15, 15, 2, 29);

function json(value: unknown, status = 200): Response {
  return Response.json(value, { status, headers: { 'X-Skater-Session': binding, 'Cache-Control': 'no-store' } });
}
function empty(): Response {
  return new Response(null, { status: 204 });
}
function unavailable(): Response {
  return json({ detail: 'This action is unavailable in the static demo.' }, 403);
}
function notFound(): Response {
  return json({ detail: 'Not found' }, 404);
}
function body(options: RequestInit): Record<string, unknown> {
  if (typeof options.body !== 'string') return {};
  try {
    const value: unknown = JSON.parse(options.body);
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  } catch { return {}; }
}
function withinBounds(park: Skatepark, query: URLSearchParams): boolean {
  const south = Number(query.get('south') ?? -90);
  const north = Number(query.get('north') ?? 90);
  const west = Number(query.get('west') ?? -180);
  const east = Number(query.get('east') ?? 180);
  return park.latitude >= south && park.latitude <= north && (west <= east
    ? park.longitude >= west && park.longitude <= east
    : park.longitude >= west || park.longitude <= east);
}
function friendship(account: typeof accounts[number]) {
  return { id: account.id, friend: publicUser(account), status: account.relationship === 'friend' ? 'accepted' : 'pending' };
}
function summary(ride: FreeRide) {
  const { path_data, ...result } = ride;
  void path_data;
  return result;
}

export const browserApiRequest: ApiTransport = async (path, options = {}) => {
  options.signal?.throwIfAborted();
  const url = new URL(path, 'https://skaters.invalid');
  if (url.origin !== 'https://skaters.invalid' || !url.pathname.startsWith('/api/')) return unavailable();
  const route = url.pathname.slice(4).replace(/\/$/, '');
  const query = url.searchParams;
  const method = (options.method ?? 'GET').toUpperCase();
  const get = method === 'GET';
  const paginated = query.has('after') || query.has('before');

  if (get && route === '/capabilities') return json({ public_registration: false, youth_registration: false, live_location: true, meetups: true, guardian_pairing: false });
  if (get && route === '/users/me') return json(user);
  if (get && route === '/users/session') return empty();
  if (get && route === '/auth/email-verification/status') return json({ verified: true, delivery_available: false });
  if (get && route === '/auth/email-change/status') return json({ delivery_available: false });
  if (get && route === '/location/viewers') return json(demoLocationViewers());
  const locationShare = route.match(/^\/location\/share\/(\d+)(?:\/(revision))?$/);
  if (locationShare) {
    const friendId = Number(locationShare[1]);
    const friend = accounts.find(account => account.id === friendId && account.relationship === 'friend');
    if (!friend) return notFound();
    if (get && locationShare[2] === 'revision') return json({ revision: demoLocationRevision(friendId) });
    if (locationShare[2]) return unavailable();
    if (method === 'POST') {
      if (new Headers(options.headers).get('X-Skater-Share-Revision') !== demoLocationRevision(friendId)) {
        return json({ detail: 'Sharing permissions changed. Please try again.' }, 409);
      }
      return json(grantDemoLocation(publicUser(friend)));
    }
    if (method === 'DELETE') {
      revokeDemoLocation(friendId);
      return empty();
    }
    return unavailable();
  }
  if (get && route === '/guardians') return json([]);
  if (get && route === '/meetups/active') return json(meetupPins.filter(pin => Date.parse(pin.expires_at) > Date.now()));
  const meetup = route.match(/^\/meetups\/(\d+)(?:\/(revision|route))?$/);
  if (meetup) {
    const friendId = Number(meetup[1]);
    if (!accounts.some(account => account.id === friendId && account.relationship === 'friend')) return notFound();
    if (method === 'POST' && meetup[2] === 'route') {
      const target = query.get('pin');
      if (target !== 'own' && target !== 'friend') return json({ detail: 'Invalid meetup target' }, 422);
      const changes = body(options);
      const pin = meetupPins.find(item => item.friend_id === friendId && item.owner_id === (target === 'own' ? accountId : friendId) && item.expires_at === changes.pin_expires_at && Date.parse(item.expires_at) > Date.now());
      if (!pin) return notFound();
      return demoRoute(changes, pin, options.signal);
    }
    if (meetup[2] === 'route') return unavailable();
    if (get && meetup[2] === 'revision') return json({ revision: '0'.repeat(32) });
    if (get) return json(meetupPins.filter(pin => pin.friend_id === friendId && Date.parse(pin.expires_at) > Date.now()));
    if (method === 'PUT' || method === 'DELETE') {
      const changes = body(options);
      if (method === 'PUT' && (typeof changes.latitude !== 'number' || typeof changes.longitude !== 'number' || !Number.isFinite(changes.latitude) || !Number.isFinite(changes.longitude) || Math.abs(changes.latitude) > 90 || Math.abs(changes.longitude) > 180)) return json({ detail: 'Invalid coordinates' }, 422);
      const existing = meetupPins.findIndex(pin => pin.friend_id === friendId && pin.owner_id === accountId);
      if (existing >= 0) meetupPins.splice(existing, 1);
      if (method === 'PUT' && typeof changes.latitude === 'number' && typeof changes.longitude === 'number') {
        const park = verifiedParks().find(item => Math.abs(item.latitude - Number(changes.latitude)) < 0.00001 && Math.abs(item.longitude - Number(changes.longitude)) < 0.00001);
        addMeetup(friendId, accountId, changes.latitude, changes.longitude, 60, park?.id ?? null);
      }
      return empty();
    }
  }
  if (method === 'PUT' && route === '/users/me') {
    const changes = body(options);
    for (const key of ['username', 'full_name', 'country_code', 'marker_emoji'] as const) {
      const value = changes[key];
      if (value === null || typeof value === 'string') profile[key] = value;
    }
    return json(profile);
  }

  if (get && route === '/skateparks/countries') return json(parkCountries);
  if (get && route === '/skateparks') return json(verifiedParks().filter(park => withinBounds(park, query) && (!query.has('country_code') || query.get('country_code') === park.country_code)).slice(0, 500));
  if (get && route === '/skateparks/search') {
    return json(searchParks(query.get('q') ?? ''));
  }
  if (get && route === '/skateparks/clusters') {
    const matches = verifiedParks().filter(park => withinBounds(park, query));
    return json(clusterParks(matches, Number(query.get('zoom') ?? 0)));
  }
  if (get && route === '/skateparks/my-submissions') return json(paginated ? [] : parks.filter(park => park.status === 'pending'));
  if (get && route === '/users/me/favorite-parks') return json(paginated ? [] : verifiedParks().filter(park => favorites.has(park.id)));
  if (get && route === '/users/me/park-activity') {
    const ids = query.getAll('park_id').map(Number);
    const visit_counts: Record<string, number> = {};
    for (const id of ids) {
      const count = checkins.filter(item => item.skatepark_id === id).length;
      if (count) visit_counts[String(id)] = count;
    }
    return json({ visit_counts, favorite_ids: ids.filter(id => favorites.has(id)) });
  }
  if (get && route === '/users/me/logbook') {
    if (paginated) return json([]);
    return json(verifiedParks().flatMap(park => {
      const visits = checkins.filter(item => item.skatepark_id === park.id).map(item => item.timestamp).sort();
      return visits.length ? [{ park, first_visit: visits[0], last_visit: visits[visits.length - 1], total_visits: visits.length }] : [];
    }).sort((a, b) => b.last_visit.localeCompare(a.last_visit)));
  }
  const favorite = route.match(/^\/users\/me\/favorite-parks\/(\d+)$/);
  if (favorite) {
    const park = verifiedParks().find(item => item.id === Number(favorite[1]));
    if (!park) return notFound();
    if (method === 'PUT') { favorites.add(park.id); return json(park); }
    if (method === 'DELETE') { favorites.delete(park.id); return empty(); }
  }
  const parkRoute = route.match(/^\/skateparks\/(\d+)(?:\/(checkins|checkin|conditions|route))?$/);
  if (parkRoute) {
    const park = verifiedParks().find(item => item.id === Number(parkRoute[1]));
    if (!park) return notFound();
    if (method === 'POST' && parkRoute[2] === 'route') return demoRoute(body(options), park, options.signal);
    if (get && !parkRoute[2]) return json(park);
    if (get && parkRoute[2] === 'conditions') {
      // Do not invent current access, attendance or surface reports for real locations.
      return json({ park_id: park.id, conditions: [] });
    }
    if (get && parkRoute[2] === 'checkins') return json({ items: paginated ? [] : checkins.filter(item => item.skatepark_id === park.id).sort((a, b) => b.timestamp.localeCompare(a.timestamp)), next_before: null });
    if (method === 'POST' && parkRoute[2] === 'checkin') {
      const item = { id: nextCheckinId++, stable_id: crypto.randomUUID(), skatepark_id: park.id, timestamp: new Date().toISOString() };
      checkins.push(item);
      return json(item);
    }
  }
  const checkin = route.match(/^\/skateparks\/checkins\/([a-f0-9-]+)$/);
  if (method === 'DELETE' && checkin) {
    const index = checkins.findIndex(item => item.stable_id === checkin[1]);
    if (index < 0) return notFound();
    checkins.splice(index, 1);
    return empty();
  }

  if (get && route === '/friends') return json({
    accepted: paginated ? [] : accounts.filter(item => item.relationship === 'friend').map(friendship),
    pending_incoming: paginated ? [] : accounts.filter(item => item.relationship === 'incoming').map(friendship),
    pending_outgoing: paginated ? [] : accounts.filter(item => item.relationship === 'outgoing').map(friendship),
  });
  if (get && route === '/friends/blocks') return json(paginated ? [] : accounts.filter(item => item.relationship === 'blocked').map(publicUser));
  const accept = route.match(/^\/friends\/accept\/(\d+)$/);
  if (method === 'PUT' && accept) {
    const account = accounts.find(item => item.id === Number(accept[1]) && item.relationship === 'incoming');
    if (!account) return notFound();
    account.relationship = 'friend';
    return json(friendship(account));
  }

  if (get && route === '/rides') return json({ items: paginated ? [] : rides.map(summary), next_before: null });
  const rideRoute = route.match(/^\/rides\/(\d+)$/);
  if (rideRoute) {
    const index = rides.findIndex(item => item.id === Number(rideRoute[1]));
    if (index < 0) return notFound();
    const ride = rides[index];
    if (get) return json(ride);
    if (method === 'DELETE') { rides.splice(index, 1); return empty(); }
    if (method === 'PATCH') {
      const title = body(options).title;
      if (typeof title !== 'string' && title !== null) return json({ detail: 'Invalid title' }, 422);
      ride.title = typeof title === 'string' ? title.trim() || null : null;
      return json(summary(ride));
    }
  }
  return unavailable();
};
