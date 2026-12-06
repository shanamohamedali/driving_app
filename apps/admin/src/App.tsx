import { useEffect, useState } from 'react';
import {
  BOOKING_STATUSES,
  formatPaise,
  STATUS_LABELS,
  type Booking,
  type BookingStatus,
  type ApplicationStatus,
  type DriverApplication,
  type DriverProfile,
  type PricingRules,
} from '@app/shared';
import { api, usePoll, useSession } from '@app/shared/web';

const TABS = ['bookings', 'applications', 'drivers', 'payouts', 'pricing'] as const;
type Tab = (typeof TABS)[number];
/** Instant bookings nobody has accepted after this long need a human. */
const STALE_SEARCH_MS = 2 * 60_000;

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function App() {
  const { me, logout } = useSession();
  const [tab, setTab] = useState<Tab>('bookings');
  return (
    <>
      <header className="bar">
        <div className="row">
          <strong>Povaam Admin</strong>
          <nav className="tabs">
            {TABS.map((t) => (
              <button key={t} aria-current={tab === t ? 'page' : undefined} onClick={() => setTab(t)}>
                {t[0]!.toUpperCase() + t.slice(1)}
              </button>
            ))}
          </nav>
        </div>
        <div className="row">
          <span className="muted">{me.email}</span>
          <button className="secondary" onClick={logout}>
            Sign out
          </button>
        </div>
      </header>
      <main className="page wide stack">
        {tab === 'bookings' && <Bookings />}
        {tab === 'applications' && <Applications />}
        {tab === 'drivers' && <Drivers />}
        {tab === 'payouts' && <Payouts />}
        {tab === 'pricing' && <Pricing />}
      </main>
    </>
  );
}

function Bookings() {
  const [status, setStatus] = useState<BookingStatus | ''>('');
  const bookings = usePoll(() => api<Booking[]>(`/admin/bookings${status ? `?status=${status}` : ''}`), 10_000);
  const drivers = usePoll(() => api<DriverProfile[]>('/admin/drivers'), 30_000);
  useEffect(() => void bookings.refresh(), [status]); // eslint-disable-line react-hooks/exhaustive-deps

  const act = async (path: string, body: unknown) => {
    try {
      await api(path, { body });
    } catch (e) {
      alert(errorText(e));
    }
    void bookings.refresh();
  };

  const needsAttention = (b: Booking) =>
    b.status === 'searching' &&
    (b.scheduledAt
      ? new Date(b.scheduledAt).getTime() - Date.now() < 2 * 3_600_000
      : Date.now() - new Date(b.createdAt).getTime() > STALE_SEARCH_MS);

  return (
    <section className="stack">
      <div className="row spread">
        <h2>Bookings</h2>
        <select value={status} onChange={(e) => setStatus(e.target.value as BookingStatus | '')} style={{ maxWidth: 220 }}>
          <option value="">All statuses</option>
          {BOOKING_STATUSES.map((s) => (
            <option key={s} value={s}>
              {STATUS_LABELS[s]}
            </option>
          ))}
        </select>
      </div>
      {bookings.error && <p className="error">{bookings.error}</p>}
      <table>
        <thead>
          <tr>
            <th>When</th>
            <th>Customer</th>
            <th>Car</th>
            <th>Pickup</th>
            <th>Status</th>
            <th>Driver</th>
            <th>Fare</th>
            <th>Actions</th>
          </tr>
        </thead>
        <tbody>
          {bookings.data?.map((b) => (
            <tr key={b.id} style={needsAttention(b) ? { background: 'rgba(181, 71, 8, 0.12)' } : undefined}>
              <td>
                {b.scheduledAt ? new Date(b.scheduledAt).toLocaleString() : 'Instant'}
                <div className="muted">booked {new Date(b.createdAt).toLocaleTimeString()}</div>
              </td>
              <td>
                {b.customer.name}
                <div className="muted">{b.customer.phone}</div>
              </td>
              <td>
                {b.car.make} {b.car.model}
                <div className="muted">
                  {b.car.registrationNumber} · {b.car.transmission}
                </div>
              </td>
              <td>{b.pickupAddress}</td>
              <td>
                <span className={`badge ${b.status}`}>{STATUS_LABELS[b.status]}</span>
                {needsAttention(b) && <div className="error">needs a driver</div>}
              </td>
              <td>{b.driver ? `${b.driver.name}` : '—'}</td>
              <td>
                {b.farePaise !== null ? formatPaise(b.farePaise) : `~${formatPaise(b.estimatedFarePaise)}`}
                {b.status === 'completed' && <div className="muted">{b.paymentStatus}</div>}
              </td>
              <td>
                <div className="stack">
                  {(b.status === 'searching' || b.status === 'assigned') && (
                    <AssignDriver
                      booking={b}
                      drivers={drivers.data ?? []}
                      onAssign={(driverId) => act(`/admin/bookings/${b.id}/assign`, { driverId })}
                    />
                  )}
                  {b.status !== 'completed' && b.status !== 'cancelled' && b.status !== 'in_progress' && (
                    <button
                      className="danger"
                      onClick={() => {
                        const reason = prompt('Reason for cancelling (shown to the customer)');
                        if (reason) void act(`/admin/bookings/${b.id}/cancel`, { reason });
                      }}
                    >
                      Cancel
                    </button>
                  )}
                  {b.status === 'completed' && b.paymentStatus === 'unpaid' && (
                    <button
                      className="secondary"
                      onClick={() => {
                        if (confirm('Waive this fare? The customer will not be charged.'))
                          void act(`/admin/bookings/${b.id}/payment`, { paymentStatus: 'waived' });
                      }}
                    >
                      Waive fare
                    </button>
                  )}
                  {b.status === 'completed' && b.paymentStatus === 'waived' && (
                    <button className="secondary" onClick={() => act(`/admin/bookings/${b.id}/payment`, { paymentStatus: 'unpaid' })}>
                      Undo waiver
                    </button>
                  )}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {bookings.data?.length === 0 && <p className="muted">No bookings.</p>}
    </section>
  );
}

function AssignDriver({
  booking,
  drivers,
  onAssign,
}: {
  booking: Booking;
  drivers: DriverProfile[];
  onAssign: (driverId: string) => void;
}) {
  const [driverId, setDriverId] = useState('');
  const eligible = drivers.filter(
    (d) => d.approved && (booking.car.transmission === 'manual' ? d.canDriveManual : d.canDriveAutomatic),
  );
  return (
    <div className="row">
      <select value={driverId} onChange={(e) => setDriverId(e.target.value)} style={{ maxWidth: 180 }}>
        <option value="">{booking.driver ? 'Reassign to…' : 'Assign to…'}</option>
        {eligible.map((d) => (
          <option key={d.userId} value={d.userId}>
            {d.online ? '● ' : '○ '}
            {d.name}
          </option>
        ))}
      </select>
      <button disabled={!driverId} onClick={() => onAssign(driverId)}>
        Assign
      </button>
    </div>
  );
}

const APPLICATION_LABELS: Record<ApplicationStatus, string> = {
  new: 'New',
  contacted: 'Contacted',
  approved: 'Approved',
  rejected: 'Rejected',
};

/** Applications from the public "Drive with us" page. Call, check documents in person, then approve. */
function Applications() {
  const { data, error, refresh } = usePoll(() => api<DriverApplication[]>('/admin/driver-applications'), 30_000);
  const open = data?.filter((a) => a.status === 'new' || a.status === 'contacted') ?? [];
  const closed = data?.filter((a) => a.status === 'approved' || a.status === 'rejected') ?? [];

  return (
    <section className="stack">
      <h2>Driver applications</h2>
      <p className="muted">
        From the website's "Drive with us" form. Call the applicant, check their licence and police verification in person, then
        approve to create their driver account.
      </p>
      {error && <p className="error">{error}</p>}
      {data && open.length === 0 && <p className="muted">No open applications.</p>}
      {open.map((a) => (
        <ApplicationCard key={a.id} application={a} onChange={refresh} />
      ))}
      {closed.length > 0 && (
        <details>
          <summary className="muted">Approved and rejected ({closed.length})</summary>
          <table>
            <tbody>
              {closed.map((a) => (
                <tr key={a.id}>
                  <td>{a.name}</td>
                  <td>{a.phone}</td>
                  <td>{a.district}</td>
                  <td>{APPLICATION_LABELS[a.status]}</td>
                  <td className="muted">{new Date(a.createdAt).toLocaleDateString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
    </section>
  );
}

function ApplicationCard({ application: a, onChange }: { application: DriverApplication; onChange: () => void }) {
  const [notes, setNotes] = useState(a.adminNotes ?? '');
  const [email, setEmail] = useState(a.email ?? '');
  const [message, setMessage] = useState<string | null>(null);

  const run = async (fn: () => Promise<unknown>) => {
    setMessage(null);
    try {
      await fn();
      onChange();
    } catch (e) {
      setMessage(errorText(e));
    }
  };
  const update = (body: { status?: ApplicationStatus; adminNotes?: string }) =>
    run(() => api(`/admin/driver-applications/${a.id}`, { method: 'PATCH', body }));

  return (
    <div className="card stack">
      <div className="row spread">
        <strong>{a.name}</strong>
        <span className={`badge ${a.status === 'new' ? 'searching' : 'assigned'}`}>{APPLICATION_LABELS[a.status]}</span>
      </div>
      <div className="row">
        <a href={`tel:${a.phone}`}>{a.phone}</a>
        <span className="muted">{a.district}</span>
        <span className="muted">{a.yearsDriving} years driving</span>
        <span className="muted">
          {[a.canDriveManual && 'Manual', a.canDriveAutomatic && 'Automatic'].filter(Boolean).join(' and ')}
        </span>
        {a.heardFrom && <span className="muted">Heard from: {a.heardFrom}</span>}
        <span className="muted">Applied {new Date(a.createdAt).toLocaleString()}</span>
      </div>
      <label>
        Notes from your call
        <textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} onBlur={() => notes !== (a.adminNotes ?? '') && update({ adminNotes: notes })} />
      </label>
      <div className="row">
        {a.status === 'new' && (
          <button className="secondary" onClick={() => update({ status: 'contacted', adminNotes: notes })}>
            Mark contacted
          </button>
        )}
        <input
          type="email"
          placeholder="Email they'll sign in with"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          style={{ maxWidth: 260 }}
        />
        <button
          disabled={!email}
          onClick={() =>
            run(async () => {
              if (notes !== (a.adminNotes ?? '')) await api(`/admin/driver-applications/${a.id}`, { method: 'PATCH', body: { adminNotes: notes } });
              await api(`/admin/driver-applications/${a.id}/approve`, { body: { email } });
            })
          }
        >
          Approve as driver
        </button>
        <button className="danger" onClick={() => update({ status: 'rejected', adminNotes: notes })}>
          Reject
        </button>
      </div>
      {message && <p className="error">{message}</p>}
    </div>
  );
}

function Drivers() {
  const { data, error, refresh } = usePoll(() => api<DriverProfile[]>('/admin/drivers'), 30_000);
  const empty = { email: '', name: '', phone: '', canDriveManual: true, canDriveAutomatic: true, approved: false };
  const [form, setForm] = useState(empty);
  const [formError, setFormError] = useState<string | null>(null);

  const patch = async (id: string, body: Partial<DriverProfile>) => {
    await api(`/admin/drivers/${id}`, { method: 'PATCH', body }).catch((e: unknown) => alert(errorText(e)));
    void refresh();
  };

  return (
    <section className="stack">
      <h2>Drivers</h2>
      {error && <p className="error">{error}</p>}
      <table>
        <thead>
          <tr>
            <th>Name</th>
            <th>Contact</th>
            <th>Approved</th>
            <th>Manual</th>
            <th>Automatic</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          {data?.map((d) => (
            <tr key={d.userId}>
              <td>{d.name}</td>
              <td>
                {d.phone}
                <div className="muted">{d.email}</div>
              </td>
              <td>
                <input type="checkbox" checked={d.approved} onChange={(e) => patch(d.userId, { approved: e.target.checked })} />
              </td>
              <td>
                <input type="checkbox" checked={d.canDriveManual} onChange={(e) => patch(d.userId, { canDriveManual: e.target.checked })} />
              </td>
              <td>
                <input
                  type="checkbox"
                  checked={d.canDriveAutomatic}
                  onChange={(e) => patch(d.userId, { canDriveAutomatic: e.target.checked })}
                />
              </td>
              <td>
                {d.online ? 'Online' : 'Offline'}
                {d.lastSeenAt && <div className="muted">seen {new Date(d.lastSeenAt).toLocaleString()}</div>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <form
        className="card stack"
        style={{ maxWidth: 520 }}
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            await api('/admin/drivers', { body: form });
            setForm(empty);
            setFormError(null);
            void refresh();
          } catch (err) {
            setFormError(errorText(err));
          }
        }}
      >
        <h2>Add a driver</h2>
        <span className="muted">They sign in to the driver app with this email (Google account).</span>
        <input required type="email" placeholder="Email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
        <input required placeholder="Full name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        <input required type="tel" placeholder="Phone" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
        <div className="row">
          <label className="inline">
            <input type="checkbox" checked={form.canDriveManual} onChange={(e) => setForm({ ...form, canDriveManual: e.target.checked })} />
            Manual
          </label>
          <label className="inline">
            <input
              type="checkbox"
              checked={form.canDriveAutomatic}
              onChange={(e) => setForm({ ...form, canDriveAutomatic: e.target.checked })}
            />
            Automatic
          </label>
          <label className="inline">
            <input type="checkbox" checked={form.approved} onChange={(e) => setForm({ ...form, approved: e.target.checked })} />
            Documents verified (approve now)
          </label>
        </div>
        {formError && <p className="error">{formError}</p>}
        <button type="submit">Add driver</button>
      </form>
    </section>
  );
}

interface PayoutRow {
  driverId: string;
  name: string;
  earnedPaise: number;
  paidOutPaise: number;
  owedPaise: number;
}

function Payouts() {
  const { data, error, refresh } = usePoll(() => api<PayoutRow[]>('/admin/payouts'), 60_000);
  return (
    <section className="stack">
      <h2>Driver payouts</h2>
      <p className="muted">Pay drivers by bank transfer or UPI, then record it here with the reference number.</p>
      {error && <p className="error">{error}</p>}
      <table>
        <thead>
          <tr>
            <th>Driver</th>
            <th>Earned</th>
            <th>Paid out</th>
            <th>Owed</th>
            <th>Record payout</th>
          </tr>
        </thead>
        <tbody>
          {data?.map((r) => (
            <tr key={r.driverId}>
              <td>{r.name}</td>
              <td>{formatPaise(r.earnedPaise)}</td>
              <td>{formatPaise(r.paidOutPaise)}</td>
              <td>
                <strong>{formatPaise(r.owedPaise)}</strong>
              </td>
              <td>
                <RecordPayout row={r} onDone={refresh} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function RecordPayout({ row, onDone }: { row: PayoutRow; onDone: () => void }) {
  const [rupees, setRupees] = useState('');
  const [reference, setReference] = useState('');
  return (
    <form
      className="row"
      onSubmit={async (e) => {
        e.preventDefault();
        try {
          await api('/admin/payouts', {
            body: { driverId: row.driverId, amountPaise: Math.round(Number(rupees) * 100), reference: reference || undefined },
          });
          setRupees('');
          setReference('');
        } catch (err) {
          alert(errorText(err));
        }
        onDone();
      }}
    >
      <input required type="number" min="1" step="0.01" placeholder="₹" value={rupees} onChange={(e) => setRupees(e.target.value)} style={{ maxWidth: 110 }} />
      <input placeholder="UTR / ref" value={reference} onChange={(e) => setReference(e.target.value)} style={{ maxWidth: 140 }} />
      <button type="submit">Save</button>
    </form>
  );
}

function Pricing() {
  const [rules, setRules] = useState<PricingRules | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  useEffect(() => void api<PricingRules>('/admin/pricing').then(setRules), []);
  if (!rules) return <p className="muted">Loading…</p>;

  // Money fields are edited in rupees and stored in paise.
  const money = (key: keyof PricingRules, label: string) => (
    <label>
      {label} (₹)
      <input
        type="number"
        min="0"
        step="1"
        value={rules[key] / 100}
        onChange={(e) => setRules({ ...rules, [key]: Math.round(Number(e.target.value) * 100) })}
      />
    </label>
  );
  const int = (key: keyof PricingRules, label: string, max: number) => (
    <label>
      {label}
      <input type="number" min="0" max={max} step="1" value={rules[key]} onChange={(e) => setRules({ ...rules, [key]: Number(e.target.value) })} />
    </label>
  );

  return (
    <form
      className="card stack"
      style={{ maxWidth: 520 }}
      onSubmit={async (e) => {
        e.preventDefault();
        try {
          setRules(await api<PricingRules>('/admin/pricing', { method: 'PUT', body: rules }));
          setMessage('Saved. New prices apply to new bookings only.');
        } catch (err) {
          setMessage(errorText(err));
        }
      }}
    >
      <h2>Pricing</h2>
      {money('baseFarePaise', 'Base fare')}
      {int('baseMinutes', 'Minutes included in base fare', 720)}
      {int('extraBlockMinutes', 'Extra time billed in blocks of (minutes)', 120)}
      {money('extraBlockPaise', 'Price per extra block')}
      {money('nightSurchargePaise', 'Night surcharge')}
      <div className="row">
        {int('nightStartHour', 'Night starts (hour, IST)', 23)}
        {int('nightEndHour', 'Night ends (hour, IST)', 23)}
      </div>
      <label>
        Platform commission (%)
        <input
          type="number"
          min="0"
          max="100"
          step="0.5"
          value={rules.commissionBps / 100}
          onChange={(e) => setRules({ ...rules, commissionBps: Math.round(Number(e.target.value) * 100) })}
        />
      </label>
      {message && <p className="muted">{message}</p>}
      <button type="submit">Save pricing</button>
    </form>
  );
}
