/* Модалка запису (#signup): відкриття з data-open-form, кнопки-пігулки data-group / data-time,
   надсилання FormData на Cloudflare Worker з атрибута data-endpoint форми. */
const m = document.getElementById('signup');
const wrap = document.getElementById('signup-form-wrap');
const done = document.getElementById('signup-done');
const form = document.getElementById('signup-form') as HTMLFormElement | null;
const err = document.getElementById('signup-error');

if (m && wrap && done && form && err) {
  const ON = 'border: 1.5px solid var(--bd-navy, #0F2B46); background: var(--bg-navy, #0F2B46); color: #FFFFFF';
  const OFF = 'border: 1.5px solid var(--bd, #D4E5F2); background: var(--bg-soft, #F7FBFE); color: var(--fg, #0F2B46)';
  const pick = (kind: 'group' | 'time', val: string | null) => {
    form.querySelectorAll('[data-' + kind + ']').forEach((b) => {
      const on = b.getAttribute('data-' + kind) === val;
      b.setAttribute('style', on ? ON : OFF);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    const input = form.querySelector<HTMLInputElement>('input[name="' + kind + '"]');
    if (input) input.value = val || '';
  };
  let closing = 0;
  const open = (group: string | null) => {
    if (closing) { clearTimeout(closing); closing = 0; m.classList.remove('pv-closing'); }
    wrap.hidden = false; done.hidden = true; err.hidden = true;
    if (group) pick('group', group);
    m.hidden = false; document.body.style.overflow = 'hidden';
  };
  const close = () => {
    if (m.hidden || closing) return;
    m.classList.add('pv-closing');
    closing = window.setTimeout(() => { m.hidden = true; m.classList.remove('pv-closing'); document.body.style.overflow = ''; closing = 0; }, 250);
  };
  document.addEventListener('touchstart', () => {}, { passive: true }); // :active на iOS
  document.querySelectorAll('[data-open-form]').forEach((b) => b.addEventListener('click', () => open(b.getAttribute('data-open-form'))));
  m.querySelectorAll('[data-close-form]').forEach((b) => b.addEventListener('click', close));
  m.addEventListener('click', (e) => { if (e.target === m) close(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !m.hidden) close(); });
  form.querySelectorAll('[data-group]').forEach((b) => b.addEventListener('click', () => pick('group', b.getAttribute('data-group'))));
  form.querySelectorAll<HTMLTextAreaElement>('.pv-autogrow').forEach((t) => {
    const fit = () => { t.style.height = 'auto'; t.style.height = Math.min(t.scrollHeight + (t.offsetHeight - t.clientHeight), 240) + 'px'; };
    t.addEventListener('input', fit);
  });
  form.querySelectorAll('[data-time]').forEach((b) => b.addEventListener('click', () => pick('time', b.getAttribute('data-time'))));

  // Надсилання: кнопка «Надсилаємо…» і неактивна до відповіді; успіх — екран подяки, помилка — номер телефону
  const btn = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  const label = btn.querySelector<HTMLElement>('.pv-submit-label')!;
  const idle = label.textContent;
  const phone = form.querySelector<HTMLInputElement>('input[name="phone"]')!;
  let busy = false;
  const phoneOk = (v: string) => {
    const s = v.replace(/[\s().\- ]/g, ''), d = s.replace(/^\+/, '');
    if (!/^\+?\d+$/.test(s)) return false;
    if (d.indexOf('380') === 0) return d.length === 12;
    return s.charAt(0) === '+' ? d.length >= 10 && d.length <= 15 : /^0?\d{9}$/.test(d);
  };
  phone.addEventListener('input', () => phone.setCustomValidity(''));
  const sent = () => {
    wrap.hidden = true; done.hidden = false; form.reset(); pick('group', ''); pick('time', '');
    form.querySelectorAll<HTMLElement>('.pv-autogrow').forEach((t) => { t.style.height = ''; });
  };
  const failed = () => { err.hidden = false; err.scrollIntoView({ block: 'nearest' }); };
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (busy) return;
    if (!phoneOk(phone.value)) { phone.setCustomValidity('Вкажіть номер повністю, наприклад +380 67 123 45 67'); phone.reportValidity(); return; }
    const endpoint = form.getAttribute('data-endpoint');
    err.hidden = true;
    if (!endpoint) { failed(); return; }
    busy = true; btn.disabled = true; btn.setAttribute('aria-busy', 'true'); label.textContent = 'Надсилаємо…';
    const ctrl = window.AbortController ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), 15000) : undefined;
    fetch(endpoint, { method: 'POST', headers: { Accept: 'application/json' }, body: new FormData(form), signal: ctrl ? ctrl.signal : undefined })
      .then((r) => r.json().catch(() => ({})).then((j: { ok?: boolean }) => { if (!r.ok || !j.ok) throw new Error('send'); }))
      .then(sent, failed)
      .then(() => { clearTimeout(timer); busy = false; btn.disabled = false; btn.removeAttribute('aria-busy'); label.textContent = idle; });
  });
}
