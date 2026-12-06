/**
 * Everything on the public website that is about YOUR business lives here.
 * Values marked PLACEHOLDER are made up: replace them before launch.
 * Pages use them as {{key}} (see vite.config.ts).
 */
export const site = {
  brand: 'Drive Book', // PLACEHOLDER: your brand name
  legalName: 'Drive Book Private Limited', // PLACEHOLDER: registered company name (for Terms, Privacy, Razorpay)
  domain: 'example.com', // PLACEHOLDER: your domain, without https://

  phoneDisplay: '+91 00000 00000', // PLACEHOLDER: support phone, as shown
  phoneHref: '+910000000000', // PLACEHOLDER: same number, digits only with +91
  whatsapp: '910000000000', // PLACEHOLDER: WhatsApp number, digits only with 91, no +
  email: 'hello@example.com', // PLACEHOLDER
  address: 'Office address, Kochi, Kerala 682000', // PLACEHOLDER: registered address (Razorpay asks for one)
  supportHours: '7 am to 11 pm, every day', // PLACEHOLDER
  grievanceOfficer: 'Name of grievance officer', // PLACEHOLDER: required in the privacy policy under the DPDP Act

  // Driver requirements shown on the "Drive with us" page. PLACEHOLDER: set your own.
  driverMinAge: '21',
  driverMinLicenceYears: '3',
  driverShare: '80%', // what drivers keep of each fare; keep in step with the commission in Drive Admin
  driverCallbackDays: '2 working days',

  // Where the "Book a driver" and driver app links go.
  urls: {
    book: { dev: 'http://localhost:5173', prod: 'https://app.example.com' }, // PLACEHOLDER prod domain
    driverApp: { dev: 'http://localhost:5174', prod: 'https://driver.example.com' }, // PLACEHOLDER prod domain
  },
} as const;
