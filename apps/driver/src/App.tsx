import { useEffect, useRef, useState } from 'react';
import { formatPaise, isInServiceArea, STATUS_LABELS, type Booking, type DriverProfile } from '@app/shared';
import { api, usePoll, useSession } from '@app/shared/web';

const LOCATION_PUSH_MS = 30_000;

type LatLng = { lat: number; lng: number };

/** Indiranagar, Bengaluru: stands in for GPS in dev builds when testing from outside the city. */
const DEV_SAMPLE_LOCATION: LatLng = { lat: 12.9784, lng: 77.6408 };
const devAdjust = (pos: LatLng): LatLng =>
  import.meta.env.DEV && !isInServiceArea(pos.lat, pos.lng) ? DEV_SAMPLE_LOCATION : pos;

export function App() {
  const { me, logout } = useSession();
  const [profile, setProfile] = useState<DriverProfile | null>(null);
  const [error, setError] = useState<string | null>(null);
  const position = useRef<LatLng | null>(null);

  useEffect(() => {
    api<DriverProfile>('/driver/profile').then(setProfile, (e: Error) => setError(e.message));
  }, []);

  // While online: watch GPS and report the latest position every 30s.
  // Note: browsers pause this when the PWA is in the background (see README).
  const online = profile?.online ?? false;
  useEffect(() => {
    if (!online || !navigator.geolocation) return;
    const watch = navigator.geolocation.watchPosition(
      (p) => (position.current = devAdjust({ lat: p.coords.latitude, lng: p.coords.longitude })),
      () => setError('Allow location access to receive nearby bookings'),
      { enableHighAccuracy: true },
    );
    const push = () => {
      if (position.current) void api('/driver/status', { method: 'PUT', body: { online: true, ...position.current } });
    };
    const timer = setInterval(push, LOCATION_PUSH_MS);
    return () => {
      navigator.geolocation.clearWatch(watch);
      clearInterval(timer);
    };
  }, [online]);

  const setOnline = async (next: boolean) => {
    setError(null);
    try {
      const pos = next ? await currentPosition() : null;
      position.current = pos;
      setProfile(await api<DriverProfile>('/driver/status', { method: 'PUT', body: { online: next, ...pos } }));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <>
      <header className="bar">
        <strong>Drive Partner</strong>
        <div className="row">
          <span className="muted">{me.name}</span>
          <button className="secondary" onClick={logout}>
            Sign out
          </button>
        </div>
      </header>
      <main className="page stack">
        {error && <p className="error">{error}</p>}
        {!profile ? (
          <p className="muted">Loading…</p>
        ) : !profile.approved ? (
          <div className="card">Your account is waiting for approval. We'll let you know once your documents are verified.</div>
        ) : (
          <>
            <div className="card row spread">
              <span>
                You are <strong>{online ? 'online' : 'offline'}</strong>
              </span>
              <button className={online ? 'danger' : undefined} onClick={() => setOnline(!online)}>
                {online ? 'Go offline' : 'Go online'}
              </button>
            </div>
            <MyTrips />
            {online && <Requests />}
          </>
        )}
      </main>
    </>
  );
}

function currentPosition(): Promise<LatLng> {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error('Location is not available on this device'));
    navigator.geolocation.getCurrentPosition(
      (p) => resolve(devAdjust({ lat: p.coords.latitude, lng: p.coords.longitude })),
      () => (import.meta.env.DEV ? resolve(DEV_SAMPLE_LOCATION) : reject(new Error('Allow location access to go online'))),
      { enableHighAccuracy: true, timeout: 15_000 },
    );
  });
}

const mapsLink = (b: Booking) => `https://www.google.com/maps/dir/?api=1&destination=${b.pickupLat},${b.pickupLng}`;
const when = (b: Booking) => (b.scheduledAt ? new Date(b.scheduledAt).toLocaleString() : 'Now');

function Requests() {
  const { data, error, refresh } = usePoll(() => api<Booking[]>('/driver/requests'), 10_000);
  if (error) return <p className="error">{error}</p>;
  return (
    <section className="stack">
      <h2>Nearby requests</h2>
      {!data?.length && <p className="muted">No requests nearby right now. This list refreshes every 10 seconds.</p>}
      {data?.map((b) => (
        <div key={b.id} className="card stack">
          <div className="row spread">
            <strong>{when(b)}</strong>
            <span className="muted">{b.distanceKm} km away</span>
          </div>
          <span>{b.pickupAddress}</span>
          <span className="muted">
            {b.car.make} {b.car.model} · {b.car.transmission} · {b.estimatedMinutes / 60} h · est. {formatPaise(b.estimatedFarePaise)}
          </span>
          <button
            onClick={async () => {
              await api(`/driver/bookings/${b.id}/accept`, { body: {} }).catch((e: Error) => alert(e.message));
              void refresh();
            }}
          >
            Accept
          </button>
        </div>
      ))}
    </section>
  );
}

interface DriverBookings {
  bookings: Booking[];
  earnings: { earnedPaise: number; paidOutPaise: number; owedPaise: number };
}

function MyTrips() {
  const { data, error, refresh } = usePoll(() => api<DriverBookings>('/driver/bookings'), 10_000);
  if (error) return <p className="error">{error}</p>;
  if (!data) return null;
  const active = data.bookings.filter((b) => b.status === 'assigned' || b.status === 'in_progress');
  const done = data.bookings.filter((b) => b.status === 'completed').slice(0, 10);

  return (
    <>
      {active.length > 0 && (
        <section className="stack">
          <h2>Your trips</h2>
          {active.map((b) => (
            <ActiveTrip key={b.id} booking={b} onChange={refresh} />
          ))}
        </section>
      )}
      <section className="card stack">
        <h2>Earnings</h2>
        <div className="row spread">
          <span>Earned</span>
          <strong>{formatPaise(data.earnings.earnedPaise)}</strong>
        </div>
        <div className="row spread">
          <span>Paid out</span>
          <span>{formatPaise(data.earnings.paidOutPaise)}</span>
        </div>
        <div className="row spread">
          <span>Due to you</span>
          <strong>{formatPaise(data.earnings.owedPaise)}</strong>
        </div>
        {done.length > 0 && (
          <table>
            <tbody>
              {done.map((b) => (
                <tr key={b.id}>
                  <td>{new Date(b.endedAt ?? b.createdAt).toLocaleDateString()}</td>
                  <td>
                    {b.car.make} {b.car.model}
                  </td>
                  <td>{formatPaise(b.driverEarningPaise ?? 0)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </>
  );
}

function ActiveTrip({ booking: b, onChange }: { booking: Booking; onChange: () => void }) {
  const [otp, setOtp] = useState('');
  const act = (path: string, body: unknown = {}) =>
    api(`/driver/bookings/${b.id}/${path}`, { body })
      .catch((e: Error) => alert(e.message))
      .finally(onChange);

  return (
    <div className="card stack">
      <div className="row spread">
        <strong>{when(b)}</strong>
        <span className={`badge ${b.status}`}>{STATUS_LABELS[b.status]}</span>
      </div>
      <span>{b.pickupAddress}</span>
      <span className="muted">
        {b.car.make} {b.car.model} · {b.car.registrationNumber} · {b.car.transmission}
      </span>
      <div className="row">
        <span>{b.customer.name}</span>
        {b.customer.phone && <a href={`tel:${b.customer.phone}`}>Call {b.customer.phone}</a>}
        <a href={mapsLink(b)} target="_blank" rel="noreferrer">
          Navigate
        </a>
      </div>
      {b.status === 'assigned' && (
        <>
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault();
              void act('start', { otp });
            }}
          >
            <input
              inputMode="numeric"
              maxLength={4}
              placeholder="Customer's 4-digit code"
              value={otp}
              onChange={(e) => setOtp(e.target.value.replace(/\D/g, ''))}
              style={{ maxWidth: 220 }}
            />
            <button type="submit" disabled={otp.length !== 4}>
              Start trip
            </button>
          </form>
          <button
            className="danger"
            onClick={() => {
              const reason = prompt('Why are you releasing this booking?');
              if (reason !== null) void act('release', { reason });
            }}
          >
            Release booking
          </button>
        </>
      )}
      {b.status === 'in_progress' && (
        <>
          <span className="muted">Started {new Date(b.startedAt!).toLocaleTimeString()}</span>
          <button
            onClick={() => {
              if (confirm('End this trip? The fare is calculated from the time driven.')) void act('end');
            }}
          >
            End trip
          </button>
        </>
      )}
    </div>
  );
}
