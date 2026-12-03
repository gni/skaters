import { useEffect, useMemo, useState } from 'react';
import { CircleMarker, MapContainer, Polyline, Popup, TileLayer } from 'react-leaflet';
import { MEETUPS, PARKS, RIDES, SKATERS, type DemoSkater } from './data';

type View = 'parks' | 'crew' | 'rides' | 'meetups';

const tabs: { id: View; label: string }[] = [
  { id: 'parks', label: 'Parks' },
  { id: 'crew', label: 'Crew' },
  { id: 'rides', label: 'Rides' },
  { id: 'meetups', label: 'Meetups' },
];

function readFavorites(): number[] {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem('skaters-demo-favorites') ?? '[]');
    return Array.isArray(value) ? value.filter((id): id is number => Number.isSafeInteger(id)) : [];
  } catch {
    return [];
  }
}

function relationshipLabel(value: DemoSkater['relationship']): string {
  switch (value) {
    case 'friend': return 'Friend';
    case 'incoming': return 'Incoming request';
    case 'outgoing': return 'Request sent';
    case 'blocked': return 'Blocked example';
  }
}

function formatDistance(meters: number): string {
  return `${(meters / 1000).toFixed(2)} km`;
}

function formatDuration(seconds: number): string {
  return `${Math.round(seconds / 60)} min`;
}

export default function DemoApp() {
  const [view, setView] = useState<View>('parks');
  const [search, setSearch] = useState('');
  const [selectedParkId, setSelectedParkId] = useState(1);
  const [favorites, setFavorites] = useState<number[]>(readFavorites);
  const term = search.trim().toLocaleLowerCase();

  useEffect(() => {
    try {
      window.localStorage.setItem('skaters-demo-favorites', JSON.stringify(favorites));
    } catch {
      // The demo remains usable when browser storage is unavailable.
    }
  }, [favorites]);

  const filteredParks = useMemo(() => PARKS.filter(park =>
    `${park.name} ${park.category}`.toLocaleLowerCase().includes(term)), [term]);
  const filteredSkaters = useMemo(() => SKATERS.filter(skater =>
    `${skater.name} ${skater.username}`.toLocaleLowerCase().includes(term)), [term]);
  const filteredRides = useMemo(() => RIDES.filter(ride =>
    ride.title.toLocaleLowerCase().includes(term)), [term]);
  const filteredMeetups = useMemo(() => MEETUPS.filter(meetup => {
    const parkName = PARKS.find(park => park.id === meetup.parkId)?.name ?? '';
    return `${meetup.title} ${parkName}`.toLocaleLowerCase().includes(term);
  }), [term]);

  const selectedPark = filteredParks.find(park => park.id === selectedParkId) ?? filteredParks[0] ?? null;

  function toggleFavorite(id: number) {
    setFavorites(current => current.includes(id)
      ? current.filter(value => value !== id)
      : [...current, id]);
  }

  return (
    <main className='demo-shell'>
      <header className='demo-header'>
        <a className='demo-brand' href='./' aria-label='Skaters demo home'>
          <span className='demo-brand-mark'>S</span>
          <span>SKATERS</span>
        </a>
        <span className='demo-label'>STATIC DEMO</span>
      </header>

      <section className='demo-hero'>
        <div>
          <p className='demo-eyebrow'>SKATE · EXPLORE · CONNECT</p>
          <h1>Find your next spot.</h1>
          <p className='demo-intro'>A browser-only preview of Skaters, populated with fictional accounts and sample activity.</p>
        </div>
        <div className='demo-stats' aria-label='Demo content counts'>
          <div><strong>{PARKS.length}</strong><span>park pins</span></div>
          <div><strong>{SKATERS.length}</strong><span>skaters</span></div>
          <div><strong>{RIDES.length}</strong><span>rides</span></div>
          <div><strong>{MEETUPS.length}</strong><span>meetups</span></div>
        </div>
      </section>

      <div className='demo-notice'>
        <strong>DEMO DATA</strong>
        <span>All accounts, rides and meetups are fictional. Park pins are sample fixtures, not verified directory entries.</span>
      </div>

      <section className='demo-workspace'>
        <div className='demo-toolbar'>
          <nav className='demo-tabs' aria-label='Demo sections'>
            {tabs.map(tab => (
              <button
                key={tab.id}
                type='button'
                className={`demo-tab ${view === tab.id ? 'is-active' : ''}`}
                aria-pressed={view === tab.id}
                onClick={() => { setView(tab.id); setSearch(''); }}
              >
                {tab.label}
              </button>
            ))}
          </nav>
          <label className='demo-search'>
            <span aria-hidden='true'>⌕</span>
            <input
              type='search'
              value={search}
              onChange={event => setSearch(event.target.value)}
              placeholder={`Search ${view}...`}
              aria-label={`Search ${view}`}
            />
          </label>
        </div>

        {view === 'parks' && (
          <section className='demo-section' aria-label='Sample skateparks'>
            <div className='demo-section-heading'>
              <div><p className='demo-eyebrow'>EXPLORE</p><h2>Skatepark map</h2></div>
              <span className='demo-count'>{filteredParks.length} sample spots</span>
            </div>
            <div className='demo-map-layout'>
              <div className='demo-map-frame'>
                <MapContainer center={[48.866, 2.372]} zoom={12} scrollWheelZoom={false} className='demo-map'>
                  <TileLayer
                    attribution="&copy; <a href='https://www.openstreetmap.org/copyright'>OpenStreetMap</a> contributors"
                    url='https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png'
                  />
                  {filteredParks.map(park => (
                    <CircleMarker
                      key={park.id}
                      center={[park.latitude, park.longitude]}
                      radius={selectedPark?.id === park.id ? 10 : 7}
                      pathOptions={{ color: selectedPark?.id === park.id ? '#ffffff' : '#62d6a5', fillColor: '#62d6a5', fillOpacity: 0.9, weight: 2 }}
                      eventHandlers={{ click: () => setSelectedParkId(park.id) }}
                    >
                      <Popup>{park.name}<br />Sample fixture</Popup>
                    </CircleMarker>
                  ))}
                </MapContainer>
              </div>
              <aside className='demo-park-panel'>
                <div className='demo-panel-heading'><h3>Sample spots</h3><span>{filteredParks.length}</span></div>
                <div className='demo-park-list'>
                  {filteredParks.map(park => (
                    <button
                      type='button'
                      key={park.id}
                      className={`demo-park-row ${selectedPark?.id === park.id ? 'is-active' : ''}`}
                      onClick={() => setSelectedParkId(park.id)}
                    >
                      <span className='demo-park-row-main'>
                        <strong>{park.name}</strong>
                        <small>{park.category} · {park.status}</small>
                      </span>
                      <span className='demo-row-arrow' aria-hidden='true'>↗</span>
                    </button>
                  ))}
                  {filteredParks.length === 0 && <p className='demo-empty'>No matching sample spots.</p>}
                </div>
                {selectedPark && (
                  <div className='demo-selected-park'>
                    <div><span className='demo-eyebrow'>SELECTED SPOT</span><h3>{selectedPark.name}</h3></div>
                    <button
                      type='button'
                      className={`demo-favorite ${favorites.includes(selectedPark.id) ? 'is-favorite' : ''}`}
                      onClick={() => toggleFavorite(selectedPark.id)}
                    >
                      {favorites.includes(selectedPark.id) ? '★ Saved' : '☆ Save'}
                    </button>
                    <p>{selectedPark.category} · {selectedPark.status}</p>
                    <small>{selectedPark.latitude.toFixed(4)}, {selectedPark.longitude.toFixed(4)}</small>
                  </div>
                )}
              </aside>
            </div>
            <p className='demo-map-credit'>Map tiles by OpenStreetMap. The sample records are bundled with this page; map tiles require an internet connection.</p>
          </section>
        )}

        {view === 'crew' && (
          <section className='demo-section'>
            <div className='demo-section-heading'><div><p className='demo-eyebrow'>COMMUNITY</p><h2>Sample crew</h2></div><span className='demo-count'>{filteredSkaters.length} profiles</span></div>
            <div className='demo-card-grid'>
              {filteredSkaters.map(skater => (
                <article className='demo-card demo-skater-card' key={skater.username}>
                  <div className='demo-avatar'>{skater.name.slice(0, 1).toUpperCase()}</div>
                  <div className='demo-card-copy'><h3>{skater.name}</h3><p>@{skater.username}</p></div>
                  <span className={`demo-status status-${skater.relationship}`}>{relationshipLabel(skater.relationship)}</span>
                </article>
              ))}
              {filteredSkaters.length === 0 && <p className='demo-empty'>No matching sample profiles.</p>}
            </div>
          </section>
        )}

        {view === 'rides' && (
          <section className='demo-section'>
            <div className='demo-section-heading'><div><p className='demo-eyebrow'>ACTIVITY</p><h2>Ride log</h2></div><span className='demo-count'>{filteredRides.length} sample routes</span></div>
            <div className='demo-route-layout'>
              <div className='demo-map-frame demo-route-map-frame'>
                <MapContainer center={[48.866, 2.372]} zoom={11} scrollWheelZoom={false} className='demo-map'>
                  <TileLayer
                    attribution="&copy; <a href='https://www.openstreetmap.org/copyright'>OpenStreetMap</a> contributors"
                    url='https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png'
                  />
                  {filteredRides.map(ride => <Polyline key={ride.id} positions={ride.path} pathOptions={{ color: ride.color, weight: 4, opacity: 0.9 }} />)}
                </MapContainer>
              </div>
              <div className='demo-ride-list'>
                {filteredRides.map(ride => (
                  <article className='demo-card demo-ride-card' key={ride.id}>
                    <div className='demo-ride-heading'><span className='demo-route-dot' style={{ backgroundColor: ride.color }} /><h3>{ride.title}</h3></div>
                    <p className='demo-muted'>{ride.fixtureDay} · simplified route</p>
                    <div className='demo-ride-metrics'>
                      <div><strong>{formatDistance(ride.distanceMeters)}</strong><small>Distance</small></div>
                      <div><strong>{formatDuration(ride.durationSeconds)}</strong><small>Duration</small></div>
                      <div><strong>{ride.averageSpeedKmh.toFixed(1)} km/h</strong><small>Average speed</small></div>
                    </div>
                  </article>
                ))}
                {filteredRides.length === 0 && <p className='demo-empty'>No matching sample rides.</p>}
              </div>
            </div>
            <p className='demo-map-credit'>Routes show simplified fixture waypoints, not actual GPS recordings.</p>
          </section>
        )}

        {view === 'meetups' && (
          <section className='demo-section'>
            <div className='demo-section-heading'><div><p className='demo-eyebrow'>GET TOGETHER</p><h2>Meetup examples</h2></div><span className='demo-count'>{filteredMeetups.length} examples</span></div>
            <div className='demo-card-grid demo-meetup-grid'>
              {filteredMeetups.map(meetup => {
                const park = PARKS.find(item => item.id === meetup.parkId);
                return (
                  <article className='demo-card demo-meetup-card' key={meetup.id}>
                    <span className='demo-meetup-time'>{meetup.time}</span>
                    <h3>{meetup.title}</h3>
                    <p>{park?.name ?? 'Sample spot'}</p>
                    <div className='demo-meetup-bottom'><span>{meetup.attendees} sample attendees</span><span>Example only</span></div>
                    <small>{meetup.note}</small>
                  </article>
                );
              })}
              {filteredMeetups.length === 0 && <p className='demo-empty'>No matching sample meetups.</p>}
            </div>
          </section>
        )}
      </section>

      <footer className='demo-footer'>
        <span>SKATERS · STATIC PREVIEW</span>
        <span>No account, backend or live location is used.</span>
      </footer>
    </main>
  );
}