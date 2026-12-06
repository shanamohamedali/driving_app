// "Drive with us" application form.

const form = document.querySelector<HTMLFormElement>('#apply-form');
const done = document.querySelector<HTMLElement>('#apply-done');
const errorBox = form?.querySelector<HTMLElement>('.form-error');

function showError(message: string, field?: HTMLElement | null) {
  if (!errorBox) return;
  errorBox.textContent = message;
  errorBox.hidden = false;
  (field ?? errorBox).focus?.();
}

form?.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (errorBox) errorBox.hidden = true;

  const data = new FormData(form);
  const text = (name: string) => String(data.get(name) ?? '').trim();
  const checked = (name: string) => data.get(name) === 'on';

  // Quick checks here for fast feedback; the server checks everything again.
  const field = (name: string) => form.querySelector<HTMLElement>(`[name="${name}"]`);
  if (!text('name')) return showError('Enter your full name.', field('name'));
  if (!/^(\+?91|0)?[6-9]\d{9}$/.test(text('phone').replace(/[\s-]/g, ''))) {
    return showError('Enter a 10-digit Indian mobile number.', field('phone'));
  }
  if (!text('district')) return showError('Choose your district.', field('district'));
  if (text('yearsDriving') === '') return showError('Enter your years of driving experience.', field('yearsDriving'));
  if (!checked('canDriveManual') && !checked('canDriveAutomatic')) {
    return showError('Tick manual, automatic or both.', field('canDriveManual'));
  }
  if (!checked('consent')) return showError('Please agree so we can contact you.', field('consent'));

  const button = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  button.disabled = true;
  button.textContent = 'Sending…';
  try {
    const res = await fetch('/api/public/driver-applications', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: text('name'),
        phone: text('phone'),
        email: text('email'),
        district: text('district'),
        yearsDriving: Number(text('yearsDriving')),
        canDriveManual: checked('canDriveManual'),
        canDriveAutomatic: checked('canDriveAutomatic'),
        heardFrom: text('heardFrom') || undefined,
        consent: true,
        website: text('website'),
      }),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { error?: string } | null;
      throw new Error(body?.error ?? `Something went wrong (${res.status}). Please try again or call us.`);
    }
    for (const el of done?.querySelectorAll<HTMLElement>('[data-field]') ?? []) {
      el.textContent = text(el.dataset.field ?? '');
    }
    form.hidden = true;
    if (done) {
      done.hidden = false;
      done.focus();
    }
  } catch (e) {
    showError(e instanceof Error ? e.message : String(e));
  } finally {
    button.disabled = false;
    button.textContent = 'Send application';
  }
});
