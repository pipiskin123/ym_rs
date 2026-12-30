// The computer's full-window lyrics screen. The words themselves are drawn by app.js.
(() => {
  if (android) return;
  const main = document.querySelector('main');
  const panel = el('div', '');
  panel.id = 'nowPanel';
  panel.innerHTML = `
    <div class="np-top"><div class="np-art"><img id="npCover" alt="" hidden></div><div class="np-pulse">
      <div class="np-pulse-head"><i id="npHeart">♥</i>ПУЛЬС</div>
      <div class="np-bpm"><b id="npBpm">—</b><span>уд/мин</span></div>
      <div class="np-trace"><canvas id="npPulse"></canvas></div></div></div>
    <div class="np-card">
      <div class="np-head"><div class="np-names"><b id="npTitle"></b><span id="npArtist"></span></div>
        <button type="button" id="npPrev" title="Предыдущий"><svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 5h2.6v14H6zM19 5.2v13.6L9.6 12z"/></svg></button><button type="button" id="npToggle" title="Пауза (пробел)"><svg class="ic i-pause" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z"/></svg><svg class="ic i-play" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.2v13.6L19 12z"/></svg></button><button type="button" id="npNext" title="Следующий"><svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M15.4 5H18v14h-2.6zM5 5.2 14.4 12 5 18.8z"/></svg></button></div>
      <input type="range" id="npSeek" min="0" max="1" step="0.1" value="0">
      <div class="np-times"><span id="npTime">0:00</span><span id="npLeft">-0:00</span></div>
    </div>`;
  const fx = Object.assign(document.createElement('canvas'), { id: 'stageFx' });
  const label = Object.assign(el('div', '', 'ТЕКСТ ПЕСНИ'), { id: 'stageLabel' });
  const close = Object.assign(document.createElement('button'), { id: 'stageClose', type: 'button', textContent: '✕', title: 'Закрыть (Esc)' });
  main.prepend(fx, panel);
  main.append(label, close);

  close.onclick = () => $('lyricsButton').click();
  $('npPrev').onclick = () => $('prev').click();
  $('npNext').onclick = () => $('next').click();
  $('npToggle').onclick = () => $('toggle').click();
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && current === 'lyrics' && $('settings').hidden) close.click();
  });

  let dragging = false;
  const bar = $('npSeek');
  bar.oninput = () => { dragging = true; };
  bar.onchange = async () => {
    const seconds = Number(bar.value);
    position = lastSyncPos = seconds;
    lastSyncTime = performance.now();
    try { await run('seek', { seconds }); } finally { dragging = false; }
  };

  let shown = null, levels = [];
  let asking = false, asked = 0, last = 0, frame = 0, bass = 0;
  let painted = -1000, one = '#fc3', two = '#f33';
  // A heart line driven by the music: every drum hit draws one heartbeat.
  const trace = new Array(180).fill(0);
  let wave = [], average = 0, previous = 0, lastBeat = 0, gaps = [], owed = 0;
  const BEAT = [.08, .14, .08, 0, -.16, .55, 1, .3, -.5, -.18, 0, 0, .1, .22, .25, .16, .06];

  function listen(now, paused) {
    const low = paused ? 0 : ((levels[0] ?? 0) + (levels[1] ?? 0) + (levels[2] ?? 0) + (levels[3] ?? 0) + (levels[4] ?? 0)) / 5;
    // A hit is a quick rise of the low notes above their usual level.
    if (low > average * 1.12 + .03 && low > previous && low > .25 && now - lastBeat > 270) {
      const gap = now - lastBeat;
      lastBeat = now;
      if (gap < 1500) gaps = [...gaps, gap].slice(-12);
      const strength = Math.min(.55 + (low - average) * 2.5, 1);
      wave = BEAT.map((v) => v * strength);
      $('npHeart').animate([{ scale: 1.6 }, { scale: 1 }], 280);
      if (gaps.length >= 4) {
        const middle = [...gaps].sort((a, b) => a - b)[gaps.length >> 1];
        $('npBpm').textContent = Math.round(60000 / middle);
      }
    }
    average += (low - average) * .06;
    previous = low;
  }
  const dots = Array.from({ length: 36 }, () => ({ x: Math.random(), y: Math.random(), r: 1 + Math.random() * 3, v: .2 + Math.random() }));

  const fit = (canvas) => {
    // The soft background needs no sharpness, so it is drawn small and stretched.
    const ratio = canvas.id === 'stageFx' ? (lite ? .25 : .5) : lite ? 1 : window.devicePixelRatio || 1;
    const w = Math.round(canvas.clientWidth * ratio), h = Math.round(canvas.clientHeight * ratio);
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    return canvas.getContext('2d');
  };

  function track() {
    const t = queue[index];
    if (t === shown) return;
    shown = t;
    gaps = [];
    $('npBpm').textContent = '—';
    $('npTitle').textContent = t?.title ?? 'Ничего не играет';
    $('npArtist').textContent = !t ? '' : t.ext ? t.ext.artist : t.artists.map((a) => a.name).join(', ');
    $('npCover').hidden = !t?.cover;
    if (t?.cover) $('npCover').src = sized(t.cover, 400);
    // A new track brings new words.
    if (t && t.id !== lyricsFor && !loading) showLyrics();
  }

  function draw(now) {
    if (current !== 'lyrics') { frame = 0; return; }
    frame = requestAnimationFrame(draw);
    const calm = document.body.classList.contains('low-power');
    if (now - last < (calm ? 66 : lite ? 32 : 15)) return;
    const step = Math.min((now - last) / 16.7, 4);
    last = now;
    if (!loading) track();

    const paused = $('toggle').dataset.paused === 'true';
    if (!asking && now - asked > (calm ? 100 : 33)) {
      asking = true;
      asked = now;
      invoke('levels').then((v) => { levels = v ?? []; }).catch(() => {}).finally(() => { asking = false; });
    }
    listen(now, paused);
    bass += ((paused ? 0 : ((levels[0] ?? 0) + (levels[1] ?? 0) + (levels[2] ?? 0) + (levels[3] ?? 0)) / 4) - bass) * Math.min(.3 * step, 1);
    const still = document.body.classList.contains('still');
    // Set on the cover alone: on the whole window it made every line of the words restyle each frame.
    const art = panel.querySelector('.np-art');
    const scale = still ? '0' : bass.toFixed(2);
    if (art.style.getPropertyValue('--bass') !== scale) art.style.setProperty('--bass', scale);

    // Reading the theme is slow, so it is done twice a second rather than every frame.
    if (now - painted > 500) {
      painted = now;
      const css = getComputedStyle(document.documentElement);
      one = css.getPropertyValue('--cloud-1').trim();
      two = css.getPropertyValue('--cloud-2').trim();
    }

    // The line runs right to left, about 70 points a second whatever the screen's refresh rate.
    if (!paused) {
      for (owed += step * 1.15; owed >= 1; owed--) {
        const tremble = (Math.random() - .5) * .1 * Math.min(bass * 2, 1);
        trace.push(wave.length ? wave.shift() : tremble);
        trace.shift();
      }
    }
    const screen = $('npPulse'), c = fit(screen), w = screen.width, h = screen.height, ratio = window.devicePixelRatio || 1;
    c.clearRect(0, 0, w, h);
    const fade = c.createLinearGradient(0, 0, w, 0);
    fade.addColorStop(0, 'transparent');
    fade.addColorStop(.35, one);
    fade.addColorStop(1, one);
    c.strokeStyle = fade;
    c.lineWidth = 2.5 * ratio;
    c.lineJoin = c.lineCap = 'round';
    const point = (v, i) => [i / (trace.length - 1) * (w - 8 * ratio), h * .64 - v * h * .56];
    c.beginPath();
    trace.forEach((v, i) => c.lineTo(...point(v, i)));
    c.stroke();
    c.fillStyle = one;
    c.beginPath();
    c.arc(...point(trace.at(-1), trace.length - 1), (3 + bass * 3) * ratio, 0, Math.PI * 2);
    c.fill();

    const g = fit(fx), W = fx.width, H = fx.height;
    g.clearRect(0, 0, W, H);
    if (still || document.body.classList.contains('effects-off')) return;
    const time = now / 1000;
    [[one, .2, .25, .7], [two, .85, .8, 1]].forEach(([color, x, y, speed], i) => {
      const cx = W * (x + Math.sin(time * .21 * speed + i) * .14), cy = H * (y + Math.cos(time * .17 * speed) * .16);
      const radius = Math.max(W, H) * (.34 + bass * .14);
      const glow = g.createRadialGradient(cx, cy, 0, cx, cy, radius);
      glow.addColorStop(0, color);
      glow.addColorStop(1, 'transparent');
      g.globalAlpha = .22 + bass * .18;
      g.fillStyle = glow;
      g.fillRect(0, 0, W, H);
    });
    g.fillStyle = two;
    g.globalAlpha = .5;
    for (const d of dots) {
      if (!paused) {
        d.y -= d.v * (.0006 + bass * .003) * step;
        d.x += Math.sin(time * d.v + d.y * 9) * .0004 * step;
        if (d.y < -.02) { d.y = 1.02; d.x = Math.random(); }
      }
      g.beginPath();
      g.arc(d.x * W, d.y * H, d.r * (1 + bass), 0, Math.PI * 2);
      g.fill();
    }
    g.globalAlpha = 1;
  }

  // The card's clock and bar.
  setInterval(() => {
    if (current !== 'lyrics') return;
    const length = (queue[index]?.duration_ms ?? 0) / 1000;
    const at = Math.min(dragging ? Number(bar.value) : getSmoothPosition(), length);
    bar.max = length || 1;
    if (!dragging) bar.value = at;
    $('npTime').textContent = clock(at);
    $('npLeft').textContent = `-${clock(Math.max(length - at, 0))}`;
    $('npToggle').dataset.paused = $('toggle').dataset.paused;
  }, 200);

  document.addEventListener('viewchange', () => {
    if (current === 'lyrics' && !frame) { shown = null; frame = requestAnimationFrame(draw); }
  });
})();
