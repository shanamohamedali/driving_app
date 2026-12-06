import { formatPaise, type PublicPricing } from '@app/shared';
import './style.css';

// Mobile menu.
const toggle = document.querySelector<HTMLButtonElement>('.menu-toggle');
const header = document.querySelector<HTMLElement>('.site-header');
toggle?.addEventListener('click', () => {
  const open = toggle.getAttribute('aria-expanded') !== 'true';
  toggle.setAttribute('aria-expanded', String(open));
  header?.classList.toggle('menu-open', open);
});

// Mark the current page in the navigation.
for (const link of document.querySelectorAll<HTMLAnchorElement>('.site-nav a:not(.button)')) {
  const url = new URL(link.href);
  if (!url.hash && url.pathname === location.pathname) link.setAttribute('aria-current', 'page');
}

// Live prices: the page ships with defaults, then shows what's set in Povaam Admin.
const duration = (minutes: number) =>
  minutes % 60 === 0 ? `${minutes / 60} hour${minutes === 60 ? '' : 's'}` : `${minutes} minutes`;
const hour12 = (h: number) => (h === 0 ? '12 am' : h === 12 ? '12 pm' : h < 12 ? `${h} am` : `${h - 12} pm`);

async function showLivePrices() {
  if (!document.querySelector('[data-price]')) return;
  const res = await fetch('/api/public/pricing');
  if (!res.ok) return; // keep the defaults written in the page
  const p = (await res.json()) as PublicPricing;
  const values: Record<string, string> = {
    base: formatPaise(p.baseFarePaise),
    baseHours: duration(p.baseMinutes),
    block: formatPaise(p.extraBlockPaise),
    blockMinutes: duration(p.extraBlockMinutes),
    night: formatPaise(p.nightSurchargePaise),
    nightWindow: `${hour12(p.nightStartHour)} to ${hour12(p.nightEndHour)}`,
  };
  for (const el of document.querySelectorAll<HTMLElement>('[data-price]')) {
    const value = values[el.dataset.price ?? ''];
    if (value) el.textContent = value;
  }
}
showLivePrices().catch(() => {
  /* offline or API down: defaults stay */
});
