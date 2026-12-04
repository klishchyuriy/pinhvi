/* Поява блоків при прокрутці для браузерів без animation-timeline: view().
   Клас pv-io ставить inline-скрипт у <head> (Base.astro) ще до першого рендеру. */
if (document.documentElement.classList.contains('pv-io')) {
  const io = new IntersectionObserver((entries) => {
    let n = 0;
    entries.forEach((e) => {
      if (!e.isIntersecting) return;
      const el = e.target as HTMLElement;
      el.style.animationDelay = Math.min(n++, 4) * 90 + 'ms';
      el.classList.add('pv-seen');
      io.unobserve(el);
    });
  }, { rootMargin: '0px 0px -10% 0px', threshold: 0 });
  document.querySelectorAll('.pv-reveal,.pv-tilt').forEach((el) => io.observe(el));

  // Режим дня: прогрес скролу рахуємо самі (rAF + passive scroll), ті самі діапазони, що й у CSS:
  // лінія — кінчик на 60% висоти екрана; крапка — 56px від моменту, коли кінчик її торкається; рядок — від 72% до 60% екрана
  const line = document.querySelector<HTMLElement>('.pv-timeline-line');
  const fill = line?.querySelector<HTMLElement>('.pv-tl-fill');
  const ol = line?.parentNode?.querySelector<HTMLElement>('ol');
  if (line && fill && ol) {
    const dots = Array.from(ol.querySelectorAll<HTMLElement>('.pv-tl-dot'));
    const ins = Array.from(ol.querySelectorAll<HTMLElement>('.pv-tl-in'));
    let ticking = false;
    const set = (el: HTMLElement, p: number) => {
      p = p < 0 ? 0 : p > 1 ? 1 : p;
      el.style.animationDelay = (-p * 0.999) + 's';
    };
    const frame = () => {
      ticking = false;
      const vh = window.innerHeight, l = line.getBoundingClientRect(), o = ol.getBoundingClientRect().top;
      set(fill, (vh * 0.6 - l.top) / l.height);
      dots.forEach((d) => set(d, (vh * 0.6 - (o + d.offsetTop)) / 56));
      ins.forEach((t) => set(t, (vh * 0.72 - (o + t.offsetTop)) / (vh * 0.12 + 20)));
    };
    const req = () => { if (!ticking) { ticking = true; requestAnimationFrame(frame); } };
    window.addEventListener('scroll', req, { passive: true });
    window.addEventListener('resize', req, { passive: true });
    req();
  }
}
