// The phone's screens: a search behind the magnifier, tabs below, a small player and a full one.
(() => {
  if (!android) return;
  const svg = (d, line, name) => `<svg class="ic${line ? ' line-ic' : ''}${name ? ` ${name}` : ''}" viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
  const ICON = {
    pause: svg('M7 5h3.5v14H7zM13.5 5H17v14h-3.5z', false, 'i-pause'), play: svg('M8 5.2v13.6L19 12z', false, 'i-play'),
    prev: svg('M6 5h2.6v14H6zM19 5.2v13.6L9.6 12z'), next: svg('M15.4 5H18v14h-2.6zM5 5.2 14.4 12 5 18.8z'),
    heart: svg('M12 20S3.5 15 3.5 9a4.5 4.5 0 0 1 8.5-2 4.5 4.5 0 0 1 8.5 2c0 6-8.5 11-8.5 11Z', true),
    dislike: svg('M12 20S3.5 15 3.5 9a4.5 4.5 0 0 1 8.5-2 4.5 4.5 0 0 1 8.5 2c0 6-8.5 11-8.5 11ZM4 4l16 16', true),
    search: svg('M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14ZM16 16l5 5', true),
    close: svg('M6 6l12 12M18 6 6 18', true), down: svg('M5 9l7 7 7-7', true),
    repeat: svg('M17 3l3 3-3 3M4 11V9a3 3 0 0 1 3-3h13M7 21l-3-3 3-3M20 13v2a3 3 0 0 1-3 3H4', true),
    shuffle: svg('M3 7h4l10 10h4M3 17h4l3-3M14 10l3-3h4M18 4l3 3-3 3M18 14l3 3-3 3', true),
    words: svg('M4 6h9M4 12h16M4 18h12M17 6h3', true),
  };
  const button = (id, html, title, action) => {
    const node = Object.assign(document.createElement('button'), { id, type: 'button', innerHTML: html, title });
    if (action) node.onclick = action;
    return node;
  };
  const click = (id) => () => $(id).click();
  const toggleIcons = ICON.pause + ICON.play;
  const header = document.querySelector('header');

  // Tabs at the bottom; the header keeps the equalizer, the settings and the magnifier.
  const tabs = Object.assign(document.createElement('nav'), { id: 'tabs' });
  tabs.append($('waveButton'), $('likes'), $('chart'), $('playlists'));
  document.body.append(tabs);
  let tab = 'waveButton';
  const mark = () => {
    for (const b of tabs.children) b.classList.toggle('here', b.id === (current === 'wave' ? 'waveButton' : tab));
  };
  tabs.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    tab = b.id;
    search(false);
    setTimeout(mark);
  });

  const search = (open) => {
    document.body.classList.toggle('searching', open);
    $('searchToggle').innerHTML = open ? ICON.close : ICON.search;
    if (open) $('query').focus(); else $('query').blur();
  };
  header.append(button('searchToggle', ICON.search, 'Поиск', () => search(!document.body.classList.contains('searching'))));

  // Mood, character and language of the wave hide behind one chip.
  const tune = button('tune', 'Настроить волну', 'Настроить волну', () => $('waveOptions').classList.toggle('open'));
  $('stage').prepend(tune);

  // The row under the cover on the wave screen.
  const pill = Object.assign(document.createElement('div'), { id: 'wavePill' });
  const inWave = () => queue === waveQueue && index >= 0;
  pill.append(
    button('pillToggle', toggleIcons, 'Пауза', () => (inWave() ? $('toggle').click() : startWave())),
    button('pillTitle', '<span></span>', 'Открыть плеер', () => (inWave() ? open() : startWave())),
    button('pillLike', ICON.heart, 'Нравится', click('like')),
  );
  $('stage').append(pill);
  // Tapping the cover opens the player instead of the album page.
  $('waveCover').addEventListener('click', (e) => { e.stopImmediatePropagation(); open(); }, true);

  // The small player on the other screens.
  const mini = Object.assign(document.createElement('div'), { id: 'mini', hidden: true });
  const miniOpen = button('miniOpen', '<img alt=""><span><b></b><small></small></span>', 'Открыть плеер', () => open());
  mini.append(miniOpen, button('miniLike', ICON.heart, 'Нравится', click('like')), button('miniToggle', toggleIcons, 'Пауза', click('toggle')));
  document.body.append(mini);

  // The full player.
  const player = Object.assign(document.createElement('section'), { id: 'player' });
  player.setAttribute('aria-label', 'Плеер');
  player.innerHTML = `<div id="playerBack"><img alt=""></div>
    <div class="pl-top"></div><img id="plCover" alt="">
    <div class="pl-names"><b></b><span></span></div>
    <div class="pl-seek"><input type="range" id="plSeek" min="0" max="1" step="0.1" value="0"><div><span></span><span></span></div></div>
    <div class="pl-keys"></div><div class="pl-more"></div>`;
  player.querySelector('.pl-top').append(button('plClose', ICON.down, 'Свернуть', () => close()), Object.assign(document.createElement('span'), { id: 'plFrom' }));
  player.querySelector('.pl-keys').append(
    button('plDislike', ICON.dislike, 'Не нравится', click('dislike')), button('plPrev', ICON.prev, 'Предыдущий', click('prev')),
    button('plToggle', toggleIcons, 'Пауза', click('toggle')), button('plNext', ICON.next, 'Следующий', click('next')),
    button('plLike', ICON.heart, 'Нравится', click('like')));
  player.querySelector('.pl-more').append(
    button('plRepeat', ICON.repeat, 'Повтор', click('repeat')),
    button('plWords', ICON.words, 'Текст песни', () => { close(); setTimeout(() => $('lyricsButton').click()); }),
    button('plShuffle', ICON.shuffle, 'Перемешать', click('shuffle')));
  player.append(button('plWave', '▶ Моя волна', 'Слушать Мою волну', () => { close(); view('wave'); startWave(); }));
  player.inert = true;
  document.body.append(player);
  document.body.append(button('wordsClose', ICON.down, 'Закрыть текст', click('lyricsButton')));

  // The phone's Back gesture closes the player.
  function open() {
    if (index < 0 || document.body.classList.contains('player-open')) return;
    document.body.classList.add('player-open');
    player.inert = false;
    window.history.pushState({ player: true }, '');
    render();
  }
  function shut() {
    document.body.classList.remove('player-open');
    player.inert = true;
  }
  function close() {
    if (!document.body.classList.contains('player-open')) return;
    shut();
    if (window.history.state?.player) window.history.back();
  }
  addEventListener('popstate', shut);

  let dragging = false;
  const bar = $('plSeek');
  bar.oninput = () => { dragging = true; };
  bar.onchange = async () => {
    const seconds = Number(bar.value);
    position = lastSyncPos = seconds;
    lastSyncTime = performance.now();
    try { await run('seek', { seconds }); } finally { dragging = false; }
  };

  const put = (node, text) => { if (node.textContent !== text) node.textContent = text; };
  const picture = (img, src) => { if (img.getAttribute('src') !== src) { if (src) img.src = src; else img.removeAttribute('src'); } };
  function render() {
    const t = queue[index];
    const paused = $('toggle').dataset.paused;
    const liked = $('like').textContent === '♥';
    const artist = !t ? '' : t.ext ? t.ext.artist : t.artists.map((a) => a.name).join(', ');
    const length = (t?.duration_ms ?? 0) / 1000;
    const at = Math.min(dragging ? Number(bar.value) : getSmoothPosition(), length);
    const wave = inWave();

    for (const id of ['miniToggle', 'plToggle']) $(id).dataset.paused = paused;
    $('pillToggle').dataset.paused = wave ? paused : 'true';
    for (const id of ['miniLike', 'plLike', 'pillLike']) $(id).classList.toggle('on', liked);
    $('pillLike').hidden = !wave;
    put(pill.querySelector('span'), wave && t ? t.title : 'Включить Мою волну');
    pill.style.setProperty('--p', wave && length ? `${(at / length) * 100}%` : '0%');
    document.body.classList.toggle('has-track', Boolean(t));

    mini.hidden = !t || (current === 'wave' && wave);
    if (!t) return;
    put(miniOpen.querySelector('b'), t.title);
    put(miniOpen.querySelector('small'), artist);
    picture(miniOpen.querySelector('img'), t.cover ? sized(t.cover, 100) : '');
    mini.style.setProperty('--p', length ? `${(at / length) * 100}%` : '0%');

    if (!document.body.classList.contains('player-open')) return;
    put(player.querySelector('.pl-names b'), t.title);
    put(player.querySelector('.pl-names span'), artist);
    put($('plFrom'), wave ? 'Моя волна' : 'Сейчас играет');
    const cover = t.cover ? sized(t.cover, 400) : '';
    picture($('plCover'), cover);
    picture($('playerBack').firstElementChild, cover);
    bar.max = length || 1;
    if (!dragging) bar.value = at;
    bar.style.setProperty('--p', length ? `${(at / length) * 100}%` : '0%');
    const [now, total] = player.querySelectorAll('.pl-seek span');
    put(now, clock(at));
    put(total, clock(length));
    $('plShuffle').classList.toggle('on', $('shuffle').classList.contains('on'));
    $('plRepeat').classList.toggle('on', $('repeat').classList.contains('on'));
    $('plRepeat').dataset.mark = $('repeat').textContent.includes('1') ? '1' : '';
  }
  // A swipe closes: to the side on the lyrics, down on the full player.
  const swipe = (node, down, done) => {
    let x = 0, y = 0, moved = 0, way = null;
    const back = () => { node.style.transition = 'translate .2s'; node.style.translate = ''; setTimeout(() => { node.style.transition = ''; }, 220); };
    node.addEventListener('touchstart', (e) => {
      way = e.touches.length === 1 && !e.target.closest('input') && (!down || node.scrollTop <= 0) ? '' : 'no';
      ({ clientX: x, clientY: y } = e.touches[0]);
      moved = 0;
    }, { passive: true });
    node.addEventListener('touchmove', (e) => {
      if (way === 'no') return;
      const dx = e.touches[0].clientX - x, dy = e.touches[0].clientY - y;
      if (!way) {
        if (Math.hypot(dx, dy) < 12) return;
        way = (down ? dy > Math.abs(dx) : Math.abs(dx) > Math.abs(dy) * 1.3) ? 'yes' : 'no';
        if (way === 'no') return;
      }
      e.preventDefault();
      moved = down ? Math.max(dy, 0) : dx;
      node.style.transition = 'none';
      node.style.translate = down ? `0 ${moved}px` : `${moved}px 0`;
    }, { passive: false });
    const end = () => {
      if (way !== 'yes') return;
      way = 'no';
      back();
      if (Math.abs(moved) > (down ? 110 : 80)) done();
    };
    node.addEventListener('touchend', end);
    node.addEventListener('touchcancel', () => { moved = 0; end(); });
  };
  const leaveWords = () => { if (document.body.classList.contains('words')) $('lyricsButton').click(); };
  swipe($('lyrics'), false, leaveWords);
  swipe(player, true, close);
  // The Back gesture leaves the lyrics too.
  let inWords = false, wordsTimer = 0;
  new MutationObserver(() => {
    const now = document.body.classList.contains('words');
    if (now === inWords) return;
    inWords = now;
    clearTimeout(wordsTimer);
    // Waits for the player's own step back to finish.
    wordsTimer = setTimeout(() => {
      if (inWords) window.history.pushState({ words: true }, '');
      else if (window.history.state?.words) window.history.back();
    }, 150);
  }).observe(document.body, { attributes: true, attributeFilter: ['class'] });
  addEventListener('popstate', () => { if (!window.history.state?.words) leaveWords(); });

  setInterval(() => { if (!document.hidden) { render(); mark(); } }, 250);
  document.addEventListener('viewchange', () => { render(); mark(); });
})();
