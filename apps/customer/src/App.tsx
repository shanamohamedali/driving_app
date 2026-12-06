import { useEffect, useState } from 'react';
import {
  formatPaise,
  isInServiceArea,
  MAX_BOOKING_HOURS,
  MIN_BOOKING_HOURS,
  SERVICE_AREA,
  STATUS_LABELS,
  TRANSMISSIONS,
  type Booking,
  type Car,
  type Transmission,
} from '@app/shared';
import { api, usePoll, useSession } from '@app/shared/web';

type Tab = 'book' | 'bookings' | 'cars';

/** Indiranagar, Bengaluru. Dev builds only, for testing from outside the service area. */
const DEV_SAMPLE_LOCATION = { lat: 12.9719, lng: 77.6412 };

export function App() {
  const { me, logout } = useSession();
  const [tab, setTab] = useState<Tab>('book');

  return (
    <>
      <header className="bar">
        <strong>Drive Book</strong>
        <div className="row">
          <span className="muted">{me.name}</span>
          <button className="secondary" onClick={logout}>
            Sign out
          </button>
        </div>
      </header>
      <main className="page stack">
        {!me.phone ? (
          <PhoneForm />
        ) : (
          <>
            <nav className="tabs">
              {(['book', 'bookings', 'cars'] as const).map((t) => (
                <button key={t} aria-current={tab === t ? 'page' : undefined} onClick={() => setTab(t)}>
                  {{ book: 'Book a driver', bookings: 'My bookings', cars: 'My cars' }[t]}
                </button>
              ))}
            </nav>
            {tab === 'book' && <BookForm onBooked={() => setTab('bookings')} onNeedCar={() => setTab('cars')} />}
            {tab === 'bookings' && <Bookings />}
            {tab === 'cars' && <Cars />}
          </>
        )}
      </main>
    </>
  );
}

function PhoneForm() {
  const { setMe } = useSession();
  const [phone, setPhone] = useState('');
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      className="card stack"
      onSubmit={async (e) => {
        e.preventDefault();
        try {
          setMe(await api('/me', { method: 'PATCH', body: { phone } }));
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        }
      }}
    >
      <h2>Your phone number</h2>
      <p className="muted">Your driver will call this number when they arrive.</p>
      <input type="tel" inputMode="tel" placeholder="98765 43210" value={phone} onChange={(e) => setPhone(e.target.value)} />
      {error && <p className="error">{error}</p>}
      <button type="submit">Save</button>
    </form>
  );
}

function BookForm({ onBooked, onNeedCar }: { onBooked: () => void; onNeedCar: () => void }) {
  const [cars, setCars] = useState<Car[] | null>(null);
  const [carId, setCarId] = useState('');
  const [address, setAddress] = useState('');
  const [coords, setCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [when, setWhen] = useState<'now' | 'later'>('now');
  const [scheduledLocal, setScheduledLocal] = useState('');
  const [hours, setHours] = useState(2);
  const [estimate, setEstimate] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<Car[]>('/cars').then((list) => {
      setCars(list);
      if (list[0]) setCarId(list[0].id);
    });
  }, []);

  const scheduledAt = when === 'later' && scheduledLocal ? new Date(scheduledLocal).toISOString() : undefined;

  useEffect(() => {
    if (when === 'later' && !scheduledAt) return setEstimate(null);
    api<{ totalPaise: number }>('/bookings/estimate', { body: { estimatedMinutes: hours * 60, scheduledAt } })
      .then((e) => {
        setEstimate(e.totalPaise);
        setError(null);
      })
      .catch((e: Error) => {
        setEstimate(null);
        setError(e.message);
      });
  }, [hours, when, scheduledAt]);

  const locate = () => {
    if (!navigator.geolocation) return setError('Location is not available on this device');
    navigator.geolocation.getCurrentPosition(
      (p) => {
        const here = { lat: p.coords.latitude, lng: p.coords.longitude };
        if (!isInServiceArea(here.lat, here.lng)) {
          setCoords(null);
          return setError(`Sorry, we only serve ${SERVICE_AREA.city} for now`);
        }
        setError(null);
        setCoords(here);
      },
      () => setError('Allow location access so the driver can find you'),
      { enableHighAccuracy: true, timeout: 15_000 },
    );
  };

  if (!cars) return <p className="muted">Loading…</p>;
  if (!cars.length) {
    return (
      <div className="card stack">
        <p>Add your car first, so we can send a driver who can drive it.</p>
        <button onClick={onNeedCar}>Add a car</button>
      </div>
    );
  }

  return (
    <form
      className="card stack"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!coords) return setError('Set the pickup location');
        setBusy(true);
        try {
          await api<Booking>('/bookings', {
            body: {
              carId,
              pickupAddress: address,
              pickupLat: coords.lat,
              pickupLng: coords.lng,
              estimatedMinutes: hours * 60,
              scheduledAt,
            },
          });
          onBooked();
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        } finally {
          setBusy(false);
        }
      }}
    >
      <h2>Book a driver by the hour</h2>
      <span className="muted">
        Now serving {SERVICE_AREA.city}. Your driver drives your car and brings you back. Pay online when the trip ends.
      </span>
      <label>
        Car
        <select value={carId} onChange={(e) => setCarId(e.target.value)}>
          {cars.map((c) => (
            <option key={c.id} value={c.id}>
              {c.make} {c.model} · {c.registrationNumber} ({c.transmission})
            </option>
          ))}
        </select>
      </label>
      <label>
        Pickup address
        <textarea required rows={2} placeholder="House no., street, area" value={address} onChange={(e) => setAddress(e.target.value)} />
      </label>
      <div className="row">
        <button type="button" className="secondary" onClick={locate}>
          {coords ? 'Location set ✓' : 'Use my current location'}
        </button>
        {import.meta.env.DEV && !coords && (
          // For testing from outside Bengaluru. Never shown in production builds.
          <button type="button" className="secondary" onClick={() => setCoords(DEV_SAMPLE_LOCATION)}>
            Use sample Bengaluru location (dev)
          </button>
        )}
        {coords && (
          <span className="muted">
            {coords.lat.toFixed(4)}, {coords.lng.toFixed(4)}
          </span>
        )}
      </div>
      <div className="row">
        <label className="inline">
          <input type="radio" checked={when === 'now'} onChange={() => setWhen('now')} /> Now
        </label>
        <label className="inline">
          <input type="radio" checked={when === 'later'} onChange={() => setWhen('later')} /> Later
        </label>
      </div>
      {when === 'later' && (
        <label>
          Pickup time
          <input type="datetime-local" required value={scheduledLocal} onChange={(e) => setScheduledLocal(e.target.value)} />
        </label>
      )}
      <label>
        How long do you need the driver?
        <select value={hours} onChange={(e) => setHours(Number(e.target.value))}>
          {Array.from({ length: MAX_BOOKING_HOURS - MIN_BOOKING_HOURS + 1 }, (_, i) => i + MIN_BOOKING_HOURS).map((h) => (
            <option key={h} value={h}>
              {h} hour{h > 1 ? 's' : ''}
            </option>
          ))}
        </select>
      </label>
      {estimate !== null && (
        <p>
          Estimated fare: <strong>{formatPaise(estimate)}</strong>{' '}
          <span className="muted">· final fare depends on actual trip time</span>
        </p>
      )}
      {error && <p className="error">{error}</p>}
      <button type="submit" disabled={busy}>
        {busy ? 'Booking…' : 'Book driver'}
      </button>
    </form>
  );
}

function Bookings() {
  const { data, error, refresh } = usePoll(() => api<Booking[]>('/bookings'), 10_000);
  if (error) return <p className="error">{error}</p>;
  if (!data) return <p className="muted">Loading…</p>;
  if (!data.length) return <p className="muted">No bookings yet.</p>;

  return (
    <div className="stack">
      {data.map((b) => (
        <div key={b.id} className="card stack">
          <div className="row spread">
            <strong>
              {b.car.make} {b.car.model}
            </strong>
            <span className={`badge ${b.status}`}>{STATUS_LABELS[b.status]}</span>
          </div>
          <span className="muted">
            {b.scheduledAt ? new Date(b.scheduledAt).toLocaleString() : `Instant · ${new Date(b.createdAt).toLocaleString()}`} ·{' '}
            {b.estimatedMinutes / 60} h
          </span>
          <span>{b.pickupAddress}</span>

          {b.driver && (b.status === 'assigned' || b.status === 'in_progress') && (
            <div className="row spread">
              <span>
                Driver: <strong>{b.driver.name}</strong>
              </span>
              {b.driver.phone && <a href={`tel:${b.driver.phone}`}>Call {b.driver.phone}</a>}
            </div>
          )}
          {b.status === 'assigned' && (
            <div className="stack">
              <span className="muted">Share this code with your driver to start the trip</span>
              <span className="otp">{b.otp}</span>
            </div>
          )}

          {b.status === 'completed' && b.farePaise !== null ? (
            <span>
              Fare: <strong>{formatPaise(b.farePaise)}</strong> · {b.paymentStatus}
            </span>
          ) : (
            <span className="muted">Estimated {formatPaise(b.estimatedFarePaise)}</span>
          )}
          {b.cancelReason && <span className="muted">{b.cancelReason}</span>}

          {(b.status === 'searching' || b.status === 'assigned') && (
            <button
              className="danger"
              onClick={async () => {
                if (!confirm('Cancel this booking?')) return;
                await api(`/bookings/${b.id}/cancel`, { body: {} }).catch((e: Error) => alert(e.message));
                void refresh();
              }}
            >
              Cancel booking
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

function Cars() {
  const [cars, setCars] = useState<Car[]>([]);
  const [form, setForm] = useState({ make: '', model: '', registrationNumber: '', transmission: 'manual' as Transmission });
  const [error, setError] = useState<string | null>(null);
  const load = () => api<Car[]>('/cars').then(setCars);
  useEffect(() => void load(), []);

  return (
    <div className="stack">
      {cars.map((c) => (
        <div key={c.id} className="card row spread">
          <span>
            <strong>
              {c.make} {c.model}
            </strong>{' '}
            <span className="muted">
              {c.registrationNumber} · {c.transmission}
            </span>
          </span>
          <button
            className="danger"
            onClick={async () => {
              if (!confirm(`Remove ${c.make} ${c.model}?`)) return;
              await api(`/cars/${c.id}`, { method: 'DELETE' });
              void load();
            }}
          >
            Remove
          </button>
        </div>
      ))}
      <form
        className="card stack"
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            await api('/cars', { body: form });
            setForm({ make: '', model: '', registrationNumber: '', transmission: 'manual' });
            setError(null);
            void load();
          } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
          }
        }}
      >
        <h2>Add a car</h2>
        <div className="row">
          <input required placeholder="Make (e.g. Hyundai)" value={form.make} onChange={(e) => setForm({ ...form, make: e.target.value })} />
          <input required placeholder="Model (e.g. Creta)" value={form.model} onChange={(e) => setForm({ ...form, model: e.target.value })} />
        </div>
        <input
          required
          placeholder="Registration number (e.g. KA01AB1234)"
          value={form.registrationNumber}
          onChange={(e) => setForm({ ...form, registrationNumber: e.target.value })}
        />
        <label>
          Transmission
          <select value={form.transmission} onChange={(e) => setForm({ ...form, transmission: e.target.value as Transmission })}>
            {TRANSMISSIONS.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </label>
        {error && <p className="error">{error}</p>}
        <button type="submit">Add car</button>
      </form>
    </div>
  );
}
