(() => {
  'use strict';
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const body = document.body;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ====== 更新（再読み込み）したら必ずTOPから始める ====== */
  if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
  if (location.hash) history.replaceState(null, '', location.pathname + location.search);
  const toTop = () => window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
  toTop();
  window.addEventListener('load', toTop);
  window.addEventListener('pageshow', toTop);

  /* ====== 本日の出勤（仮データ：ここを書き換える） ====== */
  const CAST = [
    { name: 'れいな', age: 24, t: 160, time: '10:00 - 18:00', badge: 'NEW' },
    { name: 'みさき', age: 26, t: 157, time: '11:00 - 20:00' },
    { name: 'ゆうか', age: 22, t: 163, time: '12:00 - 22:00', badge: 'NEW' },
    { name: 'あやの', age: 28, t: 158, time: '13:00 - 21:00' },
    { name: 'かれん', age: 23, t: 165, time: '15:00 - 24:00' },
    { name: 'しおり', age: 27, t: 155, time: '16:00 - 24:00' },
    { name: 'まどか', age: 25, t: 161, time: '17:00 - 24:00' },
    { name: 'ことね', age: 21, t: 159, time: '18:00 - 24:00', badge: 'NEW' },
  ];
  const SIL = '<svg viewBox="0 0 200 240" aria-hidden="true"><path fill="rgba(255,255,255,.55)" d="M100 28c-24 0-40 18-40 44 0 17 7 31 17 39v11c0 9-6 14-18 18-27 9-45 24-49 52l-4 48h188l-4-48c-4-28-22-43-49-52-12-4-18-9-18-18v-11c10-8 17-22 17-39 0-26-16-44-40-44z"/></svg>';
  const list = $('#cast-list');
  if (list) {
    list.innerHTML = CAST.map((c, i) => `
      <li class="cast-card" style="transition-delay:${(i % 4) * 0.12}s">
        <div class="cast-photo">${SIL}<em>PHOTO</em>
          ${c.badge ? `<span class="cast-badge">${c.badge}</span>` : ''}
          <span class="cast-time">${c.time}</span>
        </div>
        <p class="cast-name">${c.name}<small>(${c.age})</small></p>
        <p class="cast-spec">T${c.t}</p>
      </li>`).join('');
    $('#cast-count').textContent = CAST.length;
  }
  const d = new Date();
  const today = $('#today');
  if (today) today.textContent = `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;

  /* ====== シルクのような光のゆらぎ（canvas） ====== */
  const TONES = {
    light: [[247, 247, 249], [198, 198, 204]],
    pearl: [[238, 238, 240], [170, 170, 176]],
    silver: [[228, 228, 231], [150, 150, 157]],
    dark: [[6, 6, 6], [74, 74, 78]],
  };
  const W = 72, H = 44;
  const silks = $$('canvas.silk').map((cv) => {
    cv.width = W; cv.height = H;
    const ctx = cv.getContext('2d');
    return { cv, ctx, img: ctx.createImageData(W, H), tone: TONES[cv.dataset.tone] || TONES.light, seed: +(cv.dataset.seed || 0) * 1.7, on: false, drawn: false };
  });
  function drawSilk(s, t) {
    const [a, b] = s.tone, px = s.img.data, k = s.seed;
    let i = 0;
    for (let y = 0; y < H; y++) {
      const v = y / H;
      for (let x = 0; x < W; x++) {
        const u = x / W;
        const w = Math.sin(u * 5.2 + k + t * 0.35 + Math.sin(v * 3.1 + t * 0.22 + k) * 1.6)
                + 0.6 * Math.sin((u + v) * 4.3 - t * 0.27 + k * 2)
                + 0.4 * Math.sin(v * 7.0 + u * 2.0 + t * 0.18);
        let m = 0.5 + 0.25 * w; m = m < 0 ? 0 : m > 1 ? 1 : m; m = m * m * (3 - 2 * m);
        px[i++] = a[0] + (b[0] - a[0]) * m;
        px[i++] = a[1] + (b[1] - a[1]) * m;
        px[i++] = a[2] + (b[2] - a[2]) * m;
        px[i++] = 255;
      }
    }
    s.ctx.putImageData(s.img, 0, 0);
    s.drawn = true;
  }
  const silkIO = new IntersectionObserver((es) => es.forEach((e) => {
    const s = silks.find((x) => x.cv === e.target); if (s) s.on = e.isIntersecting;
  }));
  silks.forEach((s) => { silkIO.observe(s.cv); drawSilk(s, 0); });
  let last = 0;
  function loop(ms) {
    if (ms - last > 40) {
      last = ms;
      const t = ms / 1000;
      silks.forEach((s) => {
        const slide = s.cv.closest('.hero-slide');
        if (s.on && (!slide || slide.classList.contains('is-active'))) drawSilk(s, t);
      });
    }
    requestAnimationFrame(loop);
  }
  if (!reduce) requestAnimationFrame(loop);

  /* ====== メインビジュアル ====== */
  const slides = $$('.hero-slide');
  const heroText = $('.hero-text');
  const texts = heroText ? JSON.parse(heroText.dataset.texts) : [];
  const dots = $('.hero-dots');
  let cur = 0, timer = null;
  function typeText(str) {
    heroText.classList.remove('is-out');
    heroText.innerHTML = '<div>' + [...str].map((ch, i) =>
      `<span style="animation-delay:${(0.25 + i * 0.045).toFixed(3)}s">${ch === ' ' ? ' ' : ch}</span>`).join('') + '</div>';
    heroText.setAttribute('aria-label', str);
  }
  function go(n) {
    cur = (n + slides.length) % slides.length;
    slides.forEach((s, i) => s.classList.toggle('is-active', i === cur));
    $$('button', dots).forEach((b, i) => b.classList.toggle('is-active', i === cur));
    heroText.classList.add('is-out');
    setTimeout(() => typeText(texts[cur % texts.length]), 800);
  }
  function startHero() {
    typeText(texts[0]);
    clearInterval(timer);
    timer = setInterval(() => go(cur + 1), 6500);
  }
  slides.forEach((_, i) => {
    const b = document.createElement('button');
    b.type = 'button'; b.setAttribute('aria-label', `スライド${i + 1}`);
    if (i === 0) b.classList.add('is-active');
    b.addEventListener('click', () => { go(i); clearInterval(timer); timer = setInterval(() => go(cur + 1), 6500); });
    dots.appendChild(b);
  });

  /* ====== ローディング → 年齢確認 ====== */
  let ok = false;
  try { ok = sessionStorage.getItem('age-ok') === '1'; } catch (e) {}
  const gate = $('#agegate');
  if (!ok) body.classList.add('is-gated');
  let opened = false;
  function open() {
    if (opened) return; opened = true;
    body.classList.remove('is-loading');
    if (ok) setTimeout(startHero, 600);
  }
  window.addEventListener('load', () => setTimeout(open, 1900));
  setTimeout(open, 4500);
  $('#age-enter').addEventListener('click', () => {
    try { sessionStorage.setItem('age-ok', '1'); } catch (e) {}
    ok = true;
    gate.classList.add('is-leaving');
    setTimeout(() => { body.classList.remove('is-gated'); startHero(); }, 1100);
  });

  /* ====== スクロールで表示 ====== */
  const io = new IntersectionObserver((es) => es.forEach((e) => {
    if (e.isIntersecting) { e.target.classList.add('is-in'); io.unobserve(e.target); }
  }), { rootMargin: '0px 0px -12% 0px', threshold: 0.12 });
  $$('.mask,.js-fade,.js-fade-up,.js-fade-down,.js-reveal,.cast-card').forEach((el) => io.observe(el));

  /* ====== パララックス・ヘッダー ====== */
  const header = $('#header'), totop = $('#totop'), spbar = $('#spbar');
  const para = $$('.js-parallax'), paraIn = $$('.js-parallax-in');
  let ticking = false;
  function onScroll() {
    ticking = false;
    const y = window.scrollY, vh = window.innerHeight;
    header.classList.toggle('is-stuck', y > vh * 0.82);
    totop.classList.toggle('is-show', y > vh);
    spbar.classList.toggle('is-show', y > vh * 0.5);
    if (reduce) return;
    para.forEach((el) => {
      const r = el.parentElement.getBoundingClientRect();
      if (r.bottom < 0 || r.top > vh) return;
      const p = (r.top + r.height / 2 - vh / 2) / vh;
      el.style.transform = `translate3d(0,${(p * -70).toFixed(1)}px,0)`;
    });
    paraIn.forEach((el) => {
      const r = el.parentElement.getBoundingClientRect();
      if (r.bottom < 0 || r.top > vh) return;
      const p = (r.top + r.height / 2 - vh / 2) / vh;
      el.style.translate = `0 ${(p * -34).toFixed(1)}px`;
    });
  }
  window.addEventListener('scroll', () => { if (!ticking) { ticking = true; requestAnimationFrame(onScroll); } }, { passive: true });
  window.addEventListener('resize', onScroll);
  onScroll();
  totop.addEventListener('click', () => window.scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' }));

  /* ====== スマホメニュー ====== */
  const burger = $('.burger'), drawer = $('#drawer');
  $$('#drawer nav a').forEach((a, i) => a.style.setProperty('--i', i));
  function setDrawer(on) {
    body.classList.toggle('is-drawer', on);
    burger.setAttribute('aria-expanded', on);
    burger.setAttribute('aria-label', on ? 'メニューを閉じる' : 'メニューを開く');
    drawer.setAttribute('aria-hidden', !on);
  }
  burger.addEventListener('click', () => setDrawer(!body.classList.contains('is-drawer')));
  $$('a', drawer).forEach((a) => a.addEventListener('click', () => setDrawer(false)));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') setDrawer(false); });
})();
