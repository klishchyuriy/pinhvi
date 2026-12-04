/* Фото з /data/photos.json (його редагує Pages CMS). Немає фото — лишається заглушка з HTML;
   одне — просто фото; кілька — карусель зі scroll-snap, крапками і стрілками. */
interface Photo { src?: string; alt?: string; focusX?: string | number; focusY?: string | number }
interface Slot { id?: string; caption?: string; photos?: Photo[] }

const hosts = document.querySelectorAll<HTMLElement>('[data-photo-slot]');
const CHEV = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6"></path></svg>';
// Кадрування: що лишити в кадрі, коли фото обрізається під картку. За замовчуванням — верх (обличчя) і центр
const FY: Record<string, number> = { 'верх': 20, 'центр': 50, 'низ': 80, top: 20, center: 50, bottom: 80 };
const FX: Record<string, number> = { 'ліворуч': 20, 'центр': 50, 'праворуч': 80, left: 20, center: 50, right: 80 };

function focus(v: unknown, map: Record<string, number>, def: number): number {
  const s = String(v == null ? '' : v).trim().toLowerCase();
  if (s in map) return map[s];
  const n = parseFloat(s);
  return isFinite(n) && n >= 0 && n <= 100 ? n : def;
}
// Pages CMS пише /assets/photos/…; сайт живе в корені домену, тож шлях лишаємо абсолютним
function path(p: unknown): string {
  const s = String(p || '').trim();
  if (!s) return '';
  if (/^([a-z]+:)?\/\//i.test(s)) return s;
  return '/' + s.replace(/^\/+/, '');
}

function build(host: HTMLElement, slot: Slot) {
  const list: { src: string; alt: string; pos: string }[] = [];
  (slot.photos || []).forEach((f) => {
    const src = path(f && f.src);
    if (src) list.push({ src, alt: String((f && f.alt) || '').trim(), pos: focus(f.focusX, FX, 50) + '% ' + focus(f.focusY, FY, 20) + '%' });
  });
  if (!list.length) return;
  const n = list.length, cap = slot.caption || '', orig = Array.from(host.childNodes), media = host.classList.contains('pv-media');
  const box = document.createElement('div'); box.className = 'pv-ph';
  let holder: HTMLElement = box, dots: HTMLElement | null = null, bad = 0;
  const restore = () => {
    box.parentNode?.removeChild(box);
    dots?.parentNode?.removeChild(dots);
    host.classList.remove('pv-ph-host');
    orig.forEach((c) => host.appendChild(c));
  };
  if (n > 1) {
    holder = document.createElement('div'); holder.className = 'pv-ph-track'; holder.tabIndex = 0;
    holder.setAttribute('role', 'region'); holder.setAttribute('aria-roledescription', 'карусель'); holder.setAttribute('aria-label', cap);
    box.appendChild(holder);
  }
  list.forEach((f, i) => {
    const im = document.createElement('img');
    im.loading = 'lazy'; im.decoding = 'async'; im.draggable = false; im.style.objectPosition = f.pos;
    im.alt = f.alt || (n > 1 ? cap + ', фото ' + (i + 1) + ' з ' + n : cap);
    im.addEventListener('error', () => { im.style.visibility = 'hidden'; if (++bad === n) restore(); });
    im.src = f.src; holder.appendChild(im);
  });
  orig.forEach((c) => host.removeChild(c));
  if (!media) host.classList.add('pv-ph-host');
  host.appendChild(box);
  if (n < 2) return;
  const dotsEl = document.createElement('div'); dots = dotsEl;
  dotsEl.className = 'pv-ph-dots'; dotsEl.setAttribute('aria-hidden', 'true');
  for (let i = 0; i < n; i++) dotsEl.appendChild(document.createElement('span'));
  box.appendChild(dotsEl);
  // у картках «Наш день» крапки в правому нижньому куті: на одній лінії з плашкою-пігулкою,
  // а якщо плашка широка (чи поруч не вміщаються) — над плашкою, по її правому краю
  const plate = media ? host.nextElementSibling as HTMLElement | null : null;
  if (plate) {
    const card = host.parentNode as HTMLElement;
    const place = () => {
      const h = card.clientHeight, w = card.clientWidth, st = dotsEl.style;
      if (!h || plate.offsetParent !== card) return;
      const pr = plate.offsetLeft + plate.offsetWidth, gap = plate.offsetLeft;
      if (plate.offsetWidth < w * .7 && pr + 8 <= w - gap - dotsEl.offsetWidth) {
        st.right = gap + 'px';
        st.bottom = (h - plate.offsetTop - plate.offsetHeight + Math.round((plate.offsetHeight - dotsEl.offsetHeight) / 2)) + 'px';
      } else {
        st.right = (w - pr) + 'px';
        st.bottom = (h - plate.offsetTop + 10) + 'px';
      }
    };
    place();
    if (window.ResizeObserver) { const ro = new ResizeObserver(place); ro.observe(plate); ro.observe(box); }
    else window.addEventListener('resize', place);
  }
  const track = holder;
  let cur = -1, raf = 0;
  const go = (i: number) => { i = Math.max(0, Math.min(n - 1, i)); track.scrollTo({ left: i * track.clientWidth, behavior: 'smooth' }); };
  const nav = (cls: string, label: string, dir: number) => {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'pv-ph-nav ' + cls; b.setAttribute('aria-label', label); b.innerHTML = CHEV;
    if (dir > 0) (b.firstChild as SVGElement).style.transform = 'scaleX(-1)';
    b.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); go(cur + dir); });
    box.appendChild(b); return b;
  };
  const prev = nav('pv-ph-prev', 'Попереднє фото', -1), next = nav('pv-ph-next', 'Наступне фото', 1);
  const sync = () => {
    raf = 0;
    const w = track.clientWidth || 1, i = Math.max(0, Math.min(n - 1, Math.round(track.scrollLeft / w)));
    if (i === cur) return;
    cur = i;
    for (let k = 0; k < n; k++) dotsEl.children[k].classList.toggle('pv-on', k === i);
    prev.hidden = i === 0; next.hidden = i === n - 1;
  };
  track.addEventListener('scroll', () => { if (!raf) raf = requestAnimationFrame(sync); }, { passive: true });
  track.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft') { e.preventDefault(); go(cur - 1); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); go(cur + 1); }
  });
  sync();
}

if (hosts.length && 'fetch' in window) {
  fetch('/data/photos.json', { cache: 'no-cache' })
    .then((r) => (r.ok ? r.json() : null))
    .then((d: { slots?: Slot[] } | null) => {
      if (!d || !d.slots) return;
      const by: Record<string, Slot> = {};
      d.slots.forEach((s) => { if (s && s.id) by[s.id] = s; });
      hosts.forEach((h) => { const s = by[h.getAttribute('data-photo-slot') || '']; if (s) build(h, s); });
    })
    .catch(() => {});
}
