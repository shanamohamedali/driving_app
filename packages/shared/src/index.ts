// Types and constants shared by the API and all three web apps.
// Keep this file free of Node- or browser-only imports.

/**
 * Where we take bookings: the state of Kerala, as a simplified outline
 * (lat, lng pairs, clockwise from the northern tip). It follows the
 * coast a little out to sea and the border with Karnataka and Tamil Nadu
 * to within a few km, which is enough to accept or refuse a pickup.
 */
/** "Povaam" is Malayalam for "let's go". */
export const BRAND = { name: 'Povaam', tagline: "Let's go" } as const;

export const SERVICE_AREA = {
  name: 'Kerala',
  polygon: [
    // Coast, north to south
    [12.79, 74.78], [12.5, 74.9], [12.0, 75.1], [11.75, 75.37], [11.25, 75.67], [10.85, 75.82],
    [10.5, 75.94], [10.0, 76.12], [9.5, 76.22], [9.0, 76.42], [8.5, 76.82], [8.28, 77.0],
    // Border with Tamil Nadu and Karnataka, south to north
    [8.4, 77.25], [8.6, 77.2], [8.9, 77.2], [9.3, 77.25], [9.6, 77.2], [9.9, 77.25], [10.2, 77.25],
    [10.45, 76.95], [10.65, 76.85], [10.85, 76.85], [11.05, 76.7], [11.25, 76.55], [11.45, 76.4],
    [11.6, 76.45], [11.85, 76.1], [12.05, 75.8], [12.3, 75.55], [12.6, 75.25],
  ] as ReadonlyArray<readonly [number, number]>,
} as const;

/** Bookings are hourly (round trip within the city) in whole hours. */
export const MIN_BOOKING_HOURS = 1;
export const MAX_BOOKING_HOURS = 12;

const EARTH_RADIUS_KM = 6371;

/** Great-circle distance in km. */
export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(a));
}

/** Ray-casting point-in-polygon test against SERVICE_AREA. */
export function isInServiceArea(lat: number, lng: number): boolean {
  const poly = SERVICE_AREA.polygon;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [latI, lngI] = poly[i]!;
    const [latJ, lngJ] = poly[j]!;
    if (latI > lat !== latJ > lat && lng < ((lngJ - lngI) * (lat - latI)) / (latJ - latI) + lngI) inside = !inside;
  }
  return inside;
}

export const ROLES = ['customer', 'driver', 'admin'] as const;

/** Sent by each app on every API call so the API uses that app's own session. Lowercase: Node lowercases header names. */
export const APP_HEADER = 'x-povaam-app';
export type Role = (typeof ROLES)[number];

export const TRANSMISSIONS = ['manual', 'automatic'] as const;
export type Transmission = (typeof TRANSMISSIONS)[number];

export const BOOKING_STATUSES = [
  'searching', // waiting for a driver (instant or scheduled)
  'assigned', // a driver accepted or was assigned by an admin
  'in_progress', // OTP verified, trip running
  'completed', // trip ended, fare computed
  'cancelled',
] as const;
export type BookingStatus = (typeof BOOKING_STATUSES)[number];

/** Every legal status change. The API refuses anything not listed here. */
export const BOOKING_TRANSITIONS: Record<BookingStatus, readonly BookingStatus[]> = {
  searching: ['assigned', 'cancelled'],
  assigned: ['in_progress', 'searching', 'cancelled'], // back to searching = driver unassigned
  in_progress: ['completed'],
  completed: [],
  cancelled: [],
};

export const PAYMENT_STATUSES = ['unpaid', 'paid', 'waived'] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export interface Me {
  id: string;
  role: Role;
  email: string;
  name: string;
  phone: string | null;
  photoUrl: string | null;
}

export interface Car {
  id: string;
  make: string;
  model: string;
  transmission: Transmission;
  registrationNumber: string;
}

export interface PersonSummary {
  id: string;
  name: string;
  phone: string | null;
  photoUrl: string | null;
}

export interface Booking {
  id: string;
  status: BookingStatus;
  paymentStatus: PaymentStatus;
  car: Car;
  customer: PersonSummary;
  driver: PersonSummary | null;
  pickupAddress: string;
  pickupLat: number;
  pickupLng: number;
  /** null = instant booking */
  scheduledAt: string | null;
  estimatedMinutes: number;
  estimatedFarePaise: number;
  /** Only sent to the booking's customer, so they can read it to the driver. */
  otp?: string;
  startedAt: string | null;
  endedAt: string | null;
  farePaise: number | null;
  /** Only sent to drivers and admins. */
  commissionPaise?: number | null;
  driverEarningPaise?: number | null;
  cancelReason: string | null;
  createdAt: string;
  /** Only sent to drivers looking at open requests. */
  distanceKm?: number;
}

export interface PricingRules {
  baseFarePaise: number;
  baseMinutes: number;
  extraBlockMinutes: number;
  extraBlockPaise: number;
  nightSurchargePaise: number;
  /** Hours in India time (0-23). The window wraps past midnight when start > end. */
  nightStartHour: number;
  nightEndHour: number;
  /** Platform share in basis points: 2000 = 20%. */
  commissionBps: number;
}

export interface FareBreakdown {
  basePaise: number;
  extraPaise: number;
  nightSurchargePaise: number;
  totalPaise: number;
  commissionPaise: number;
  driverEarningPaise: number;
}

export interface DriverProfile {
  userId: string;
  name: string;
  email: string;
  phone: string | null;
  approved: boolean;
  canDriveManual: boolean;
  canDriveAutomatic: boolean;
  online: boolean;
  lastLat: number | null;
  lastLng: number | null;
  lastSeenAt: string | null;
}

export const KERALA_DISTRICTS = [
  'Thiruvananthapuram',
  'Kollam',
  'Pathanamthitta',
  'Alappuzha',
  'Kottayam',
  'Idukki',
  'Ernakulam',
  'Thrissur',
  'Palakkad',
  'Malappuram',
  'Kozhikode',
  'Wayanad',
  'Kannur',
  'Kasaragod',
] as const;
export type KeralaDistrict = (typeof KERALA_DISTRICTS)[number];

export const APPLICATION_STATUSES = ['new', 'contacted', 'approved', 'rejected'] as const;
export type ApplicationStatus = (typeof APPLICATION_STATUSES)[number];

/** Someone who applied on the public website to drive with us. */
export interface DriverApplication {
  id: string;
  name: string;
  phone: string;
  email: string | null;
  district: KeralaDistrict;
  yearsDriving: number;
  canDriveManual: boolean;
  canDriveAutomatic: boolean;
  heardFrom: string | null;
  status: ApplicationStatus;
  adminNotes: string | null;
  driverUserId: string | null;
  createdAt: string;
}

/** Prices as shown on the public website (no commission). */
export type PublicPricing = Omit<PricingRules, 'commissionBps'>;

export function formatPaise(paise: number): string {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: paise % 100 === 0 ? 0 : 2,
  }).format(paise / 100);
}

export const STATUS_LABELS: Record<BookingStatus, string> = {
  searching: 'Finding a driver',
  assigned: 'Driver assigned',
  in_progress: 'Trip in progress',
  completed: 'Completed',
  cancelled: 'Cancelled',
};
