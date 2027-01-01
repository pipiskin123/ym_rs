// Android's player in the notification shade and on the lock screen.
(() => {
  if (!android) return;
  let sent = '', sentAt = 0, sentPosition = 0;

  const sync = (justStarted) => {
    const t = queue[index];
    if (!t || loading || !started) return;
    const playing = justStarted === true || $('toggle').dataset.paused !== 'true';
    const position_ms = Math.round(getSmoothPosition() * 1000);
    const state = `${t.id}|${playing}`;
    // The system counts the time itself, so it hears only about changes and jumps.
    const expected = sentPosition + (sent.endsWith('true') ? performance.now() - sentAt : 0);
    if (state === sent && Math.abs(position_ms - expected) < 2500) return;
    sent = state;
    sentAt = performance.now();
    sentPosition = position_ms;
    invoke('media_state', { info: {
      title: t.title,
      artist: t.ext ? t.ext.artist : t.artists.map((a) => a.name).join(', '),
      cover: t.cover ? sized(t.cover, 400) : '',
      duration: Math.round(t.duration_ms || 0),
      position: position_ms,
      playing,
    } }).catch(() => { sent = ''; });
  };
  setInterval(sync, 700);
  window.ymSync = sync;

  // Called from Kotlin when a button outside the app is pressed.
  window.ymMedia = (action, value) => {
    const paused = $('toggle').dataset.paused === 'true';
    if ((action === 'play' && paused) || (action === 'pause' && !paused)) $('toggle').click();
    if (action === 'next') $('next').click();
    if (action === 'prev') $('prev').click();
    if (action === 'seek') {
      position = lastSyncPos = value / 1000;
      lastSyncTime = performance.now();
      run('seek', { seconds: position }).catch(() => {});
    }
  };
})();
// The strips around the page take the theme's background.
(() => {
  if (!android) return;
  let sent = '';
  const paint = () => {
    let color = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
    if (/^#[0-9a-f]{3}$/i.test(color)) color = `#${[...color.slice(1)].map((c) => c + c).join('')}`;
    if (color === sent || !/^#[0-9a-f]{6}$/i.test(color)) return;
    sent = color;
    invoke('bar_color', { color }).catch(() => { sent = ''; });
  };
  setInterval(paint, 700);
})();

// On Linux the heavy effects are a choice.
if (linux) {
  $('fullEffectsRow').hidden = false;
  $('fullEffects').checked = fullEffects;
  $('fullEffects').onchange = () => {
    try { localStorage.setItem('fullEffects', $('fullEffects').checked ? 'yes' : 'no'); } catch {}
    location.reload();
  };
}

// How much room the saved music takes.
(() => {
  const size = (bytes) => (bytes >= 1073741824 ? `${(bytes / 1073741824).toFixed(1)} ГБ` : `${Math.round(bytes / 1048576)} МБ`);
  const paint = () => invoke('offline_usage').then(([cached, saved, limit]) => {
    $('cacheUsage').textContent = `Кэш: ${size(cached)} · скачано: ${size(saved)}`;
    $('cacheLimit').value = String(limit);
  }).catch(() => {});
  $('settingsButton').addEventListener('click', paint);
  $('cacheLimit').onchange = () => invoke('offline_limit', { megabytes: Number($('cacheLimit').value) }).then(paint);
  $('cacheClear').onclick = () => invoke('offline_clear', { all: false }).then(paint);
})();
