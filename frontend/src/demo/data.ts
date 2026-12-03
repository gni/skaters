export interface DemoPark {
  id: number;
  name: string;
  latitude: number;
  longitude: number;
  category: 'Skatepark' | 'Street spot';
  status: 'Fixture' | 'Pending review';
}

export interface DemoSkater {
  name: string;
  username: string;
  relationship: 'friend' | 'incoming' | 'outgoing' | 'blocked';
}

export interface DemoRide {
  id: number;
  title: string;
  fixtureDay: string;
  distanceMeters: number;
  durationSeconds: number;
  averageSpeedKmh: number;
  path: [number, number][];
  color: string;
}

export interface DemoMeetup {
  id: number;
  title: string;
  parkId: number;
  time: string;
  attendees: number;
  note: string;
}

// Real Paris skate locations, researched on 2026-12-02.
// Sources and coordinate provenance: docs/frontend/DEMO.md.
// Fixture IDs are local to the demo, not production directory IDs.
// Coordinates are public reference points, not surveyed entrances.
export const PARKS: DemoPark[] = [
  { id: 1, name: 'Roller parc Jemmapes', latitude: 48.87703, longitude: 2.36576, category: 'Skatepark', status: 'Fixture' },
  { id: 2, name: 'Skatepark de Charonne', latitude: 48.85636, longitude: 2.38839, category: 'Skatepark', status: 'Fixture' },
  { id: 3, name: 'EGP18 – Espace de glisse parisien', latitude: 48.90004, longitude: 2.36527, category: 'Skatepark', status: 'Fixture' },
  { id: 4, name: 'Place de la République', latitude: 48.8676, longitude: 2.3637, category: 'Street spot', status: 'Fixture' },
  { id: 5, name: 'Skatepark de la Muette', latitude: 48.86493, longitude: 2.26871, category: 'Skatepark', status: 'Fixture' },
  { id: 6, name: 'Skatepark Jules-Noël', latitude: 48.82302, longitude: 2.31403, category: 'Skatepark', status: 'Fixture' },
  { id: 7, name: 'Espace de glisse Léon-Cladel', latitude: 48.86854, longitude: 2.34287, category: 'Street spot', status: 'Fixture' },
  { id: 8, name: 'Skatepark Martin-Luther-King – Batignolles', latitude: 48.89043, longitude: 2.31517, category: 'Skatepark', status: 'Fixture' },
  { id: 9, name: 'Place de la Bastille', latitude: 48.8529832, longitude: 2.3690504, category: 'Street spot', status: 'Fixture' },
  { id: 10, name: 'Aire de glisse du Serment-de-Koufra', latitude: 48.82473, longitude: 2.30461, category: 'Skatepark', status: 'Fixture' },
  { id: 11, name: 'Bowl de la Porte d’Italie – Square Robert-Bajac', latitude: 48.81862, longitude: 2.35895, category: 'Skatepark', status: 'Fixture' },
  { id: 12, name: 'Châtelet – Les Halles', latitude: 48.8601, longitude: 2.3471, category: 'Street spot', status: 'Fixture' },
];

// Fictional accounts and relationship states from the development fixture.
export const SKATERS: DemoSkater[] = [
  { name: 'Jean Dupont', username: 'jean_dupont', relationship: 'friend' },
  { name: 'Jane Doe', username: 'jane_doe', relationship: 'friend' },
  { name: 'Marie Martin', username: 'marie_martin', relationship: 'friend' },
  { name: 'Pierre Durand', username: 'pierre_durand', relationship: 'friend' },
  { name: 'Alice Smith', username: 'alice_smith', relationship: 'friend' },
  { name: 'Bob Jones', username: 'bob_jones', relationship: 'friend' },
  { name: 'Sophie Bernard', username: 'sophie_bernard', relationship: 'friend' },
  { name: 'Paul Dubois', username: 'paul_dubois', relationship: 'friend' },
  { name: 'Emma Brown', username: 'emma_brown', relationship: 'incoming' },
  { name: 'Louis Petit', username: 'louis_petit', relationship: 'outgoing' },
  { name: 'Charlie Wilson', username: 'charlie_wilson', relationship: 'blocked' },
];

// Simplified waypoints from the development ride fixtures, not raw GPS recordings.
export const RIDES: DemoRide[] = [
  {
    id: 1,
    title: 'Canal cruise',
    fixtureDay: 'Fixture day 2',
    distanceMeters: 1716,
    durationSeconds: 900,
    averageSpeedKmh: 6.87,
    path: [[48.8764, 2.3658], [48.8801, 2.3691], [48.8849, 2.3730], [48.8892, 2.3787]],
    color: '#62d6a5',
  },
  {
    id: 2,
    title: 'Bercy riverside ride',
    fixtureDay: 'Fixture day 5',
    distanceMeters: 1136,
    durationSeconds: 900,
    averageSpeedKmh: 4.54,
    path: [[48.8339, 2.3862], [48.8355, 2.3836], [48.8382, 2.3809], [48.8411, 2.3754]],
    color: '#7fa7ff',
  },
  {
    id: 3,
    title: 'Sunday street loop',
    fixtureDay: 'Fixture day 10',
    distanceMeters: 1743,
    durationSeconds: 1200,
    averageSpeedKmh: 5.23,
    path: [[48.8677, 2.3635], [48.8702, 2.3670], [48.8737, 2.3624], [48.8705, 2.3594], [48.8677, 2.3635]],
    color: '#f0b66a',
  },
  {
    id: 4,
    title: 'Short practice',
    fixtureDay: 'Fixture day 17',
    distanceMeters: 367,
    durationSeconds: 600,
    averageSpeedKmh: 2.20,
    path: [[48.8583, 2.2689], [48.8592, 2.2710], [48.8583, 2.2689]],
    color: '#c18bfa',
  },
];

// Fictional event cards for demonstrating the meetup interface.
// These are not live meetup pins or real attendee lists.
export const MEETUPS: DemoMeetup[] = [
  { id: 1, title: 'Jemmapes session', parkId: 1, time: 'Saturday · 14:00', attendees: 4, note: 'Example meetup. No live location sharing.' },
  { id: 2, title: 'Charonne evening', parkId: 2, time: 'Saturday · 18:30', attendees: 6, note: 'Example meetup. No live location sharing.' },
  { id: 3, title: 'EGP18 session', parkId: 3, time: 'Sunday · 11:00', attendees: 3, note: 'Example meetup. No live location sharing.' },
  { id: 4, title: 'République street session', parkId: 4, time: 'Sunday · 15:00', attendees: 5, note: 'Example meetup. No live location sharing.' },
];