// Types and constants shared by the API and all three web apps.
// Keep this file free of Node- or browser-only imports.

/**
 * Where we take bookings. Launch city only: a circle around central Bengaluru
 * that covers the city and the airport. Replace with per-city polygons when expanding.
 */
export const SERVICE_AREA = {
  city: 'Bengaluru',
  centerLat: 12.9716,
  centerLng: 77.5946,
  radiusKm: 40,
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

export function isInServiceArea(lat: number, lng: number): boolean {
  return haversineKm(SERVICE_AREA.centerLat, SERVICE_AREA.centerLng, lat, lng) <= SERVICE_AREA.radiusKm;
}

export const ROLES = ['customer', 'driver', 'admin'] as const;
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
