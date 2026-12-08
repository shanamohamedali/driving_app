// Where the website and the other apps live. In production the API serves them all from one address
// (apps/api/src/frontends.ts); in development each runs on its own Vite port.
const dev = import.meta.env.DEV;

export const LINKS = {
  website: dev ? 'http://localhost:5176/' : '/',
  applyToDrive: dev ? 'http://localhost:5176/drivers.html' : '/drivers.html',
  customerApp: dev ? 'http://localhost:5173/' : '/app/',
  driverApp: dev ? 'http://localhost:5174/' : '/driver/',
  adminApp: dev ? 'http://localhost:5175/' : '/admin/',
} as const;
