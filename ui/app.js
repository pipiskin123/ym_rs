const invoke = window.__TAURI__.core.invoke;
const $ = (id) => document.getElementById(id);
// The phone has its own layout and lyrics look, see the end of app.css.
const android = /Android/i.test(navigator.userAgent);
// Linux draws the page with WebKitGTK, where blur and glass are very slow, so they start off there.
const linux = !android && /Linux/i.test(navigator.userAgent);
let fullEffects = false;
try { fullEffects = localStorage.getItem('fullEffects') === 'yes'; } catch {}
const lite = linux && !fullEffects;
if (lite) document.documentElement.classList.add('lite');
if (android) {
  document.documentElement.classList.add('android');
  const nav = Object.assign(document.createElement('div'), { id: 'phoneNav' });
  nav.append(...document.querySelectorAll('header > button'));
  document.querySelector('header').append(nav);
}
const PRESETS = {
  off: [0,0,0,0,0,0,0,0,0,0],
  bass: [7,6,5,3,1,0,0,0,0,0], deepBass: [9,8,6,3,0,-1,-2,-2,-1,0],
  treble: [0,0,0,0,0,1,3,5,6,7], bright: [-2,-2,-1,0,1,2,3,4,5,5],
  rock: [5,4,3,1,-1,-1,1,3,4,5], pop: [-1,0,2,4,5,4,2,0,-1,-1],
  electronic: [5,4,1,0,-2,1,0,2,4,5], dance: [6,5,2,0,0,3,4,4,2,1],
  classical: [4,3,2,1,-1,-1,0,2,3,4], vocal: [-3,-2,-1,1,4,4,3,2,0,-2],
  podcast: [-4,-3,-1,2,4,4,3,1,-1,-3], acoustic: [3,2,1,2,1,0,2,3,3,2],
  jazz: [4,3,1,2,-2,-2,0,2,3,4], hiphop: [6,5,2,3,-1,1,0,2,3,3],
  metal: [5,4,3,1,0,-2,2,4,5,4], piano: [2,1,0,2,2,1,2,3,3,2],
  lounge: [2,1,0,1,2,1,0,1,2,2], night: [-2,-1,1,2,1,0,-1,-2,-3,-4],
  loudness: [4,3,2,0,-1,0,2,3,2,1], warm: [3,2,2,1,0,-1,-1,0,1,1],
};
const LABELS = ['31','62','125','250','500','1k','2k','4k','8k','16k'];
let tracks = [], queue = [], index = -1, loading = false, seeking = false, started = false;

const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
// Fills the played part of the seek bar and shows the track length.
function paintSeek() {
  const seek = $('seek');
  seek.style.setProperty('--p', `${(Number(seek.value) / Math.max(Number(seek.max) || 0, 1)) * 100}%`);
  const length = clock((queue[index]?.duration_ms ?? 0) / 1000);
  if ($('duration').textContent !== length) $('duration').textContent = length;
}
const say = (text) => { $('message').textContent = text; };
const run = async (command, args) => {
  try { return await invoke(command, args); }
  catch (e) { say(String(e)); throw e; }
};

let current = 'wave', generation = 0;
function view(name) {
  current = name;
  generation++; // answers to requests made from the previous screen are ignored
  ['wave', 'list', 'lyrics'].forEach((id) => { $(id).hidden = id !== name; });
  document.body.classList.toggle('on-wave', name === 'wave');
  document.body.classList.toggle('stage', !android && name === 'lyrics');
  document.body.classList.toggle('words', android && name === 'lyrics');
  document.dispatchEvent(new Event('viewchange'));
}

// A clickable name; it never starts the track it sits on.
function link(text, action) {
  const button = Object.assign(document.createElement('button'), { type: 'button', textContent: text, className: 'link' });
  button.onclick = (e) => { e.stopPropagation(); action(); };
  return button;
}
const el = (tag, className, ...children) => {
  const node = Object.assign(document.createElement(tag), { className });
  node.append(...children);
  return node;
};
// The API returns 400x400 covers; decoding hundreds of them for 40px rows wastes memory.
const sized = (src, size) => src.replace('/400x400', `/${size}x${size}`);
const picture = (src, size = 100) => {
  const img = Object.assign(document.createElement('img'), { alt: '', loading: 'lazy', decoding: 'async' });
  if (src) img.src = sized(src, size);
  return img;
};
const artistLinks = (artists) => artists.flatMap((a, i) => [i ? ', ' : '', link(a.name, () => openPage('artist', a.id))]);
const albumLink = (album) => (album ? link(album.name, () => openPage('album', album.id)) : '');
const fullName = (t) => `${t.artists.map((a) => a.name).join(', ')} — ${t.title}`;
const trackInfo = (t) => [el('span', 'title', t.title), ' — ', ...artistLinks(t.artists), ...(t.album ? [' · ', albumLink(t.album)] : [])];

// Adds a track to "Мне нравится" right from a list, without starting it.
function paintHeart(button, on) {
  button.textContent = on ? '♥' : '♡';
  button.title = on ? 'Убрать из «Мне нравится»' : 'Добавить в «Мне нравится»';
}

function heartButton(t) {
  const button = el('button', 'fav');
  const id = String(t.id);
  paintHeart(button, liked.has(id));
  button.onclick = async (e) => {
    e.stopPropagation();
    const add = !liked.has(id);
    button.disabled = true;
    try {
      await run('mark', { list: 'likes', id, add });
      if (add) liked.add(id); else liked.delete(id);
      showLike();
      say(add ? 'Добавлено в «Мне нравится»' : 'Убрано из «Мне нравится»');
    } catch {} finally { button.disabled = false; }
  };
  return button;
}

function trackRow(t, list) {
  const li = document.createElement('li');
  li.dataset.id = t.id;
  li.className = queue[index]?.id === t.id ? 'current' : '';
  li.onclick = () => { queue = list; history = []; play(list.indexOf(t)); };
  li.append(el('div', 'row', picture(t.cover),
    el('div', 'names', el('span', 'title', t.title), el('div', 'by', ...artistLinks(t.artists))),
    el('div', 'from', albumLink(t.album)),
    clock(t.duration_ms / 1000), heartButton(t)));
  return li;
}

function render() {
  const fragment = document.createDocumentFragment();
  tracks.forEach((t) => fragment.append(trackRow(t, tracks)));
  $('tracks').replaceChildren(fragment);
}

// Switching tracks only moves the highlight; rebuilding a long list freezes the window.
function markCurrent() {
  const id = queue[index]?.id;
  for (const li of $('tracks').children) li.classList.toggle('current', li.dataset.id === String(id));
}

async function play(i, remember = true) {
  if (i < 0 || i >= queue.length) return;
  report();
  if (remember && index >= 0 && index !== i) history.push(index);
  if (history.length > 500) history.shift();
  index = i;
  const t = queue[i];
  position = 0;
  ended = false;
  loading = true;
  started = false;
  markCurrent();
  say('Загрузка…');
  try {
    let audioQuality = '192';
    try {
      const storedQuality = localStorage.getItem('audioQuality');
      if (['128', '192', '320'].includes(storedQuality)) audioQuality = storedQuality;
    } catch {}
    const d = t.ext;
    if (d) say('Загружаю звук…');
    // What is already on the device plays without a connection.
    const ok = await run('play', { track: stored(t), quality: Number(audioQuality) });
    if (!ok) return;
    $('now').replaceChildren(el('div', 'line', t.title),
      el('div', 'line', ...(d ? [d.artist] : artistLinks(t.artists))),
      el('div', 'line', albumLink(t.album)));
    $('now').title = d ? `${d.artist} — ${d.title}` : fullName(t);
    $('cover').hidden = !t.cover;
    if (t.cover) $('cover').src = sized(t.cover, 100);
    showLike();
    if (current === 'lyrics') showLyrics();
    $('seek').max = t.duration_ms / 1000;
    $('seek').value = 0;
    paintSeek();
    say('');
    started = true;
    // The notification must not wait for a timer: it also keeps the phone awake.
    window.ymSync?.(true);
    fetchAhead();
    if (t.batch !== undefined) {
      $('waveTrack').replaceChildren(...trackInfo(t));
      feedback('trackStarted', t);
      if (i >= queue.length - 3) extendWave().then(fetchAhead).catch(() => {});
    }
  } catch {}
  if (queue[index] === t) loading = false;
}

// Two tracks ahead and two behind are downloaded in advance, so switching does not wait.
let aheadTimer = 0, aheadRun = 0;
function fetchAhead() {
  clearTimeout(aheadTimer);
  const run = ++aheadRun;
  aheadTimer = setTimeout(async () => {
    let quality = 192;
    try { quality = Number(localStorage.getItem('audioQuality')) || 192; } catch {}
    // With shuffle the next track is not known yet.
    const ahead = repeat !== 'one' && (queue === waveQueue || !$('shuffle').classList.contains('on')) ? [index + 1, index + 2] : [];
    const behind = [history.at(-1) ?? index - 1, history.at(-2) ?? index - 2];
    const list = queue;
    for (const i of [ahead[0], behind[0], ahead[1], behind[1]]) {
      if (run !== aheadRun) return;
      const t = list[i];
      if (t && i !== index) await invoke('prefetch', { track: stored(t), quality }).catch(() => {});
    }
  }, 1500);
}

function showTracks(list) {
  tracks = list;
  say(tracks.length ? '' : 'Ничего не найдено');
  render();
}

async function show(command, args) {
  view('list');
  const mine = generation;
  $('head').hidden = true;
  say('Загрузка…');
  const list = await run(command, args);
  if (mine === generation) showTracks(list);
}

// Artist and album pages: a header with the cover, then albums and tracks.
async function openPage(kind, id) {
  view('list');
  const mine = generation;
  say('Загрузка…');
  const page = await run(kind, { id });
  if (mine !== generation) return;
  const albums = page.albums.map((a) => {
    const card = el('button', 'card', picture(a.cover, 200), el('span', '', a.title), el('small', '', String(a.year ?? '')));
    card.onclick = () => openPage('album', a.id);
    return card;
  });
  // Albums can also be looked up elsewhere; Yandex plays right here.
  const query = `${page.artists.map((a) => a.name).join(' ')} ${page.title}`.trim();
  const sources = el('div', 'sources', el('small', '', 'Слушать в:'), el('button', 'on', 'Яндекс'),
    ...[['soundcloud', 'SoundCloud'], ['spotify', 'Spotify']].map(([service, name]) => {
      const button = el('button', '', `${name} ↗`);
      button.title = 'Откроется поиск альбома в браузере';
      button.onclick = () => run('open_service', { service, query, albums: true });
      return button;
    }));
  const head = el('div', `hero ${kind}`, picture(page.cover, 400),
    el('div', '', el('small', '', page.subtitle), el('h1', '', page.title), el('div', '', ...artistLinks(page.artists))));
  if (kind === 'album') head.append(sources);
  $('head').replaceChildren(head, ...(albums.length ? [el('h2', '', 'Альбомы'), el('div', 'cards', ...albums), el('h2', '', 'Треки')] : []));
  $('head').hidden = false;
  showTracks(page.tracks);
  $('list').scrollTop = 0;
}

function signedIn(name) {
  $('loginForm').hidden = true;
  invoke('liked_ids').then((ids) => { liked = new Set(ids); showLike(); }).catch(() => {});
  say(`Вы вошли как ${name}`);
  window.userName = name;
  document.dispatchEvent(new Event('signedin'));
}

$('yandexLogin').onclick = async () => {
  say('Войдите в открывшемся окне');
  signedIn(await run('login_yandex'));
};
$('tokenForm').onsubmit = async (e) => {
  e.preventDefault();
  signedIn(await run('login', { token: $('token').value }));
  $('token').value = '';
};
// Tracks from other services join the same queue as Yandex ones; only their audio is loaded.
const extId = (d) => `ext:${d.service}:${d.id || d.link || `${d.artist}|${d.title}`}`;
const extTrack = (d) => ({ id: extId(d), title: d.title, artists: [], cover: d.cover, duration_ms: (d.seconds || 0) * 1000, ext: d });
function playList(list, d) {
  queue = list.map(extTrack);
  history = [];
  index = -1;
  play(list.indexOf(d));
}

$('searchForm').onsubmit = (e) => {
  e.preventDefault();
  const text = $('query').value.trim();
  if (/^https:\/\/\S+$/i.test(text)) return importLink(text).catch(() => {});
  searchTracks(text);
};
// Other services add "feat.", "Remastered" and the like, which can leave Yandex with no results.
const bare = (name) => name.replace(/\(.*?\)|\[.*?\]/g, ' ').replace(/\s(feat\.?|ft\.)\s.*$/i, '')
  .replace(/\s-\s.*(remaster|version|edit|mix|live).*$/i, '').replace(/\s+/g, ' ').trim();
const letters = (name) => name.toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}]/gu, '');

// True only if Yandex both has the track and lets it play.
async function playFromYandex(artist, title) {
  const mine = generation;
  say('Ищу в Яндекс Музыке…');
  const wanted = letters(artist), name = letters(bare(title));
  const queries = new Set([`${artist} ${title}`.trim(), `${artist} ${bare(title)}`.trim(), bare(title) || title]);
  try {
    for (const text of queries) {
      const matches = await run('search', { text });
      if (mine !== generation) return true;
      const i = matches.findIndex((t) => letters(bare(t.title)) === name &&
        (!wanted || t.artists.some((a) => letters(a.name) === wanted)));
      if (i >= 0) {
        queue = matches;
        history = [];
        await play(i);
        return started;
      }
    }
  } catch {}
  return false;
}

async function playPreview(d) {
  say('Загружаю фрагмент Deezer…');
  report();
  started = false; // a preview never moves on to another track
  loading = true;
  try {
    if (!await run('play_preview', { url: d.preview })) return true;
    queue = [{ id: 'preview', title: d.title, artists: [], cover: d.cover, duration_ms: 30000 }];
    index = 0;
    history = [];
    position = 0;
    $('now').replaceChildren(el('div', 'line', d.title), el('div', 'line', `${d.artist} (фрагмент Deezer)`));
    $('cover').hidden = !d.cover;
    if (d.cover) $('cover').src = d.cover;
    $('seek').max = 30;
    $('seek').value = 0;
    paintSeek();
    showLike();
    say('Полного трека в Яндексе нет: играет 30 секунд из Deezer');
    return true;
  } catch {
    return false;
  } finally {
    loading = false;
  }
}

// Likes from other services stay on this device: names and covers only, no audio.
const SERVICE_NAMES = { audius: 'Audius', spotify: 'Spotify', soundcloud: 'SoundCloud', youtube: 'YouTube', deezer: 'Deezer', vk: 'VK Музыка', yandex: 'Яндекс', apple: 'Apple Music' };
let localLikes = [];
try {
  const saved = JSON.parse(localStorage.getItem('localLikes'));
  if (Array.isArray(saved)) localLikes = saved;
} catch {}
const sameTrack = (a, b) => a.service === b.service && a.title === b.title && a.artist === b.artist;

function toggleLocal(d) {
  const i = localLikes.findIndex((x) => sameTrack(x, d));
  const next = i < 0 ? [d, ...localLikes] : localLikes.filter((_, n) => n !== i);
  try { localStorage.setItem('localLikes', JSON.stringify(next)); }
  catch { say('Не удалось сохранить на этом устройстве'); return i >= 0; }
  localLikes = next;
  return i < 0;
}

function externalRow(d, onRemove, list = [d]) {
  d.artist = (d.artist ?? '').replace(/ - Topic$/, '');
  const heart = el('button', 'fav');
  const paint = (on) => { heart.textContent = on ? '♥' : '♡'; heart.title = on ? 'Убрать из «Мне нравится»' : 'Нравится (на этом устройстве)'; };
  paint(localLikes.some((x) => sameTrack(x, d)));
  const li = el('li', '', el('div', 'row', picture(d.cover),
    el('div', 'names', el('span', 'title', d.title), el('div', 'by', d.artist)),
    el('div', 'from', onRemove ? SERVICE_NAMES[d.service] ?? '' : d.album),
    d.seconds ? clock(d.seconds) : '', heart));
  li.dataset.id = extId(d);
  heart.onclick = (e) => {
    e.stopPropagation();
    const on = toggleLocal(d);
    paint(on);
    if (!on && onRemove) { li.remove(); onRemove(); }
  };
  li.onclick = () => playList(list, d);
  if (d.service === 'yandex') li.onclick = () => { queue = [d.track]; history = []; play(0); };
  if (d.service !== 'audius' && d.service !== 'yandex') {
    const here = el('button', 'fav', 'Я');
    here.title = 'Найти и включить из Яндекс Музыки';
    here.onclick = async (e) => {
      e.stopPropagation();
      let artist = d.artist, title = d.title;
      if (d.service === 'youtube') {
        // The channel is not always the artist: take "Artist - Title" from the video name.
        const text = d.title.replace(/\(.*?\)|\[.*?\]/g, '').trim();
        [artist, title] = text.includes(' - ') ? text.split(/ - (.*)/s) : ['', text];
      }
      const mine = generation;
      if (await playFromYandex(artist, title) || mine !== generation) return;
      if (!(d.preview && await playPreview(d))) say('В Яндексе этот трек не играет');
    };
    heart.before(here);
  }
  return li;
}

// Imported playlists: each is its own tab in "Мне нравится", kept on this device.
let imports = [];
try {
  const saved = JSON.parse(localStorage.getItem('imports'));
  if (Array.isArray(saved)) imports = saved;
} catch {}
function saveImports(next) {
  try { localStorage.setItem('imports', JSON.stringify(next)); }
  catch { say('Не удалось сохранить: не хватает места'); return false; }
  imports = next;
  return true;
}

// A link brings the names; the sound is found only when a track is played.
async function importLink(link) {
  say('Импортирую…');
  const mine = generation;
  const got = await run('import_playlist', { link });
  const service = got.service.split('_')[0];
  const tracks = got.tracks.map((t) => (service === 'yandex'
    ? { service, title: t.title, artist: t.artists.map((a) => a.name).join(', '), album: t.album?.name ?? '', cover: t.cover ? sized(t.cover, 100) : '', seconds: Math.round(t.duration_ms / 1000), track: t }
    : { service, title: service === 'youtube' ? plain(t.title) : t.title, artist: t.artist ?? '', album: t.album ?? '', cover: t.cover ?? '', seconds: t.seconds, id: t.id }));
  // A single track goes to the likes, a list gets its own tab.
  if (/_(video|track)$/.test(got.service)) {
    if (!localLikes.some((x) => sameTrack(x, tracks[0]))) toggleLocal(tracks[0]);
    if (mine === generation) showLocalLikes();
    return;
  }
  // Importing the same link again refreshes that playlist.
  const saved = saveImports([...imports.filter((p) => p.link !== link), { link, title: got.title, tracks }]);
  if (saved && mine === generation) showImport(imports.length - 1);
}

// What is remembered about a track kept on the device.
const stored = (t) => ({
  id: String(t.id), title: t.title, duration_ms: t.duration_ms, cover: t.cover ?? '',
  artists: (t.artists ?? []).map((a) => ({ id: a.id, name: a.name })),
  album: t.album ? { id: t.album.id, name: t.album.name } : null,
  ...(t.ext ? { ext: { service: t.ext.service, id: t.ext.id, link: t.ext.link, artist: t.ext.artist, title: t.ext.title } } : {}),
});

// Downloads a whole list, a few tracks at a time. The app limits the load itself.
let downloading = false;
async function downloadAll(list, button) {
  if (downloading) { downloading = false; return; }
  if (!list.length) return say('Список пуст');
  downloading = true;
  let quality = 192;
  try { quality = Number(localStorage.getItem('audioQuality')) || 192; } catch {}
  let done = 0, failed = 0, last = '';
  const waiting = [...list];
  const progress = () => { button.textContent = `Остановить (${done + failed} из ${list.length})`; };
  progress();
  await Promise.all([1, 2].map(async () => {
    while (downloading && waiting.length) {
      const t = waiting.shift();
      try { await invoke('offline_download', { track: stored(t), quality }); done++; }
      catch (e) { failed++; last = String(e); }
      if (downloading) progress();
    }
  }));
  downloading = false;
  button.textContent = 'Скачать всё';
  say(`Скачано: ${done}${failed ? `, не получилось: ${failed} (${last})` : ''}`);
}

function downloadButton(list) {
  const button = el('button', 'download', 'Скачать всё');
  button.onclick = () => downloadAll(list(), button);
  return button;
}

async function showOffline() {
  view('list');
  likeTabs('offline');
  const mine = generation;
  const items = await run('offline_list');
  if (mine !== generation) return;
  const list = items.map((i) => i.track);
  const all = el('button', '', 'Удалить всё');
  all.onclick = async () => {
    if (all.dataset.sure !== 'yes') { all.dataset.sure = 'yes'; all.textContent = 'Точно удалить всё?'; return; }
    await run('offline_clear', { all: true });
    showOffline();
  };
  if (list.length) $('head').append(el('div', 'tabs', all));
  $('tracks').replaceChildren(...items.map((item) => {
    const t = item.track;
    const remove = el('button', 'fav', '✕');
    remove.title = 'Удалить с устройства';
    const li = el('li', queue[index]?.id === t.id ? 'current' : '', el('div', 'row', picture(t.cover),
      el('div', 'names', el('span', 'title', t.title), el('div', 'by', t.ext ? t.ext.artist : t.artists.map((a) => a.name).join(', '))),
      el('div', 'from', item.pinned ? 'Скачан' : 'Из кэша'),
      clock((t.duration_ms || 0) / 1000), remove));
    li.dataset.id = t.id;
    li.onclick = () => { queue = list; history = []; play(list.indexOf(t)); };
    remove.onclick = async (e) => {
      e.stopPropagation();
      await run('offline_remove', { key: item.key });
      li.remove();
    };
    return li;
  }));
  say(list.length ? '' : 'Пока пусто: включённые треки сохраняются здесь сами');
  $('list').scrollTop = 0;
}

function likeTabs(active) {
  const tab = (text, key, action) => {
    const button = el('button', active === key ? 'on' : '', text);
    button.onclick = action;
    return button;
  };
  const input = Object.assign(document.createElement('input'), { placeholder: 'Ссылка на плейлист, альбом или трек', autocomplete: 'off' });
  const add = el('button', '', 'Импортировать');
  add.onclick = async () => {
    const link = input.value.trim();
    if (!link) return say('Вставьте ссылку');
    add.disabled = true;
    try { await importLink(link); } catch {} finally { add.disabled = false; }
  };
  input.onkeydown = (e) => { if (e.key === 'Enter') add.click(); };
  $('head').replaceChildren(
    el('div', 'tabs', tab('Яндекс', 'yandex', showLikes), tab('Скачанное', 'offline', showOffline), tab('С других площадок', 'local', showLocalLikes),
      ...imports.map((p, i) => tab(p.title, i, () => showImport(i)))),
    el('div', 'tabs', input, add));
  $('head').hidden = false;
}

function showImport(i) {
  const list = imports[i];
  view('list');
  likeTabs(i);
  const remove = el('button', '', 'Удалить плейлист');
  remove.onclick = () => { if (saveImports(imports.filter((p) => p !== list))) showLocalLikes(); };
  $('head').append(el('div', 'tabs', downloadButton(() => list.tracks.map((d) => d.track ?? extTrack(d))), remove));
  const own = list.tracks.filter((d) => d.track).map((d) => d.track);
  $('tracks').replaceChildren(...list.tracks.map((d) => {
    const li = externalRow(d, undefined, list.tracks);
    // Yandex playlists play in order in the app's own player.
    if (d.track) li.onclick = () => { queue = own; history = []; play(own.indexOf(d.track)); };
    return li;
  }));
  say(list.tracks.length ? '' : 'В плейлисте нет треков');
  $('list').scrollTop = 0;
}

function showLikes() {
  tracks = [];
  show('likes').catch(() => {});
  likeTabs('yandex');
  $('head').append(el('div', 'tabs', downloadButton(() => tracks)));
}

function showLocalLikes() {
  view('list');
  likeTabs('local');
  $('head').append(el('div', 'tabs', downloadButton(() => localLikes.map((d) => d.track ?? extTrack(d)))));
  const note = () => say(localLikes.length ? '' : 'Пока пусто: вставьте выше ссылку на трек или плейлист');
  $('tracks').replaceChildren(...localLikes.map((d) => externalRow(d, note, localLikes)));
  note();
}

// Titles from web pages carry HTML entities.
const plain = (text) => new DOMParser().parseFromString(text ?? '', 'text/html').documentElement.textContent;

// Other services are searched only among what was imported from them: by title, artist and album.
function importedMatches(text) {
  const words = text.split(/\s+/).map(letters).filter(Boolean);
  if (!words.length) return [];
  const seen = new Set();
  return [...localLikes, ...imports.flatMap((p) => p.tracks)].filter((d) => {
    const all = letters(`${d.artist} ${d.title} ${d.album ?? ''}`);
    const key = `${d.service}|${letters(d.artist)}|${letters(d.title)}`;
    if (d.service === 'yandex' || seen.has(key) || !words.every((w) => all.includes(w))) return false;
    seen.add(key);
    return true;
  });
}

// One search over every service that needs no key. Each answer appears as soon as it arrives.
const SOURCES = [['all', 'Все'], ['yandex', 'Яндекс'], ['youtube', 'YouTube'], ['soundcloud', 'SoundCloud'], ['deezer', 'Deezer'], ['apple', 'Apple Music'], ['audius', 'Audius']];
// A service that hangs is reported as silent instead of "searching" for ever.
const inTime = (answer) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('timeout')), 40000);
  answer.then(resolve, reject).finally(() => clearTimeout(timer));
});

const ASK = {
  yandex: (query) => invoke('search', { text: query }),
  youtube: (query) => inTime(invoke('youtube_search', { query })),
  soundcloud: (query) => inTime(invoke('soundcloud_search', { query })),
  deezer: (query) => invoke('external_search', { service: 'deezer', query }),
  apple: (query) => invoke('external_search', { service: 'apple', query }),
  audius: (query) => invoke('external_search', { service: 'audius', query }),
};
let searchSource = 'all';

function searchTracks(text) {
  view('list');
  const mine = generation;
  const answers = {}; // no entry yet: still searching; null: the service did not answer
  const imported = importedMatches(text);
  const rows = (key) => {
    if (key === 'yandex') return answers.yandex.map((t) => trackRow(t, answers.yandex));
    const list = answers[key].map((d) => ({
      service: key,
      title: key === 'youtube' ? plain(d.title) : d.title,
      artist: d.artist ?? '', album: d.album || SERVICE_NAMES[key], cover: d.cover ?? '', seconds: d.seconds, preview: d.preview, id: d.id, link: d.link,
    }));
    return list.map((d) => externalRow(d, undefined, list));
  };
  const paint = () => {
    if (mine !== generation) return;
    const choose = (key) => { searchSource = key; paint(); $('list').scrollTop = 0; };
    const chips = SOURCES.map(([key, name]) => {
      const chip = el('button', key === searchSource ? 'on' : '', name);
      chip.onclick = () => choose(key);
      return chip;
    });
    $('head').replaceChildren(el('div', 'tabs chips', ...chips));
    $('head').hidden = false;
    const all = searchSource === 'all';
    const out = [];
    if (all && imported.length) out.push(el('li', 'group', 'Из импорта'), ...imported.map((d) => externalRow(d, undefined, imported)));
    for (const [key, name] of SOURCES.slice(1)) {
      if (!all && key !== searchSource) continue;
      const found = answers[key];
      const note = found === undefined ? ': ищу…' : found === null ? ': не ответил' : found.length ? '' : ': ничего не найдено';
      out.push(el('li', 'group', name + note));
      if (!found?.length) continue;
      const list = rows(key), shown = all ? (key === 'yandex' ? 8 : 4) : list.length;
      out.push(...list.slice(0, shown));
      if (list.length > shown) {
        const more = el('li', 'more', `Все из ${name} (${list.length})`);
        more.onclick = () => choose(key);
        out.push(more);
      }
    }
    $('tracks').replaceChildren(...out);
    say('');
  };
  paint();
  for (const [key, ask] of Object.entries(ASK)) {
    ask(text).then((found) => { answers[key] = found ?? null; }, () => { answers[key] = null; }).then(paint);
  }
}

$('likes').onclick = () => showLikes();
$('eqButton').onclick = () => { $('eq').hidden = !$('eq').hidden; };
$('toggle').onclick = () => run('toggle');
$('prev').onclick = () => (history.length ? play(history.pop(), false) : play(index - 1, false));
$('next').onclick = () => advance();
$('volume').oninput = () => run('volume', { value: Number($('volume').value) });
$('seek').oninput = () => { seeking = true; };
$('seek').onchange = async () => {
  try { await run('seek', { seconds: Number($('seek').value) }); } finally { seeking = false; }
};

// Моя волна
let position = 0, ended = false, waveQueue = [], extending = null, advancing = false;

// A failed report must not interrupt the music.
const feedback = (kind, t) => invoke('wave_feedback', {
  kind, batch: t.batch, track: kind === 'radioStarted' ? null : t.id, seconds: position,
}).catch(() => {});

function report() {
  const t = queue[index];
  if (started && t?.batch !== undefined) feedback(ended ? 'trackFinished' : 'skip', t);
}

function extendWave() {
  const target = waveQueue;
  extending ??= (async () => {
    const { batch, tracks: more } = await run('wave', { last: target.at(-1)?.id ?? null });
    if (target !== waveQueue) return;
    const recent = new Set(target.slice(-20).map((t) => t.id));
    const fresh = more.filter((t) => !recent.has(t.id)).map((t) => ({ ...t, batch }));
    if (!target.length && fresh.length) feedback('radioStarted', fresh[0]);
    target.push(...fresh);
  })().finally(() => { extending = null; });
  return extending;
}

// Called by the app itself when a track is over, also with the screen off.
window.ymEnded = () => {
  if (!started || loading) return;
  ended = true;
  if (repeat === 'one') play(index);
  else advance();
};

async function advance() {
  if (advancing) return;
  advancing = true;
  try {
    // The wave is endless: drop tracks that were played long ago.
    if (queue === waveQueue && index > 60) {
      const drop = index - 20;
      waveQueue.splice(0, drop);
      index -= drop;
      history = history.map((i) => i - drop).filter((i) => i >= 0);
    }
    if (index + 1 >= queue.length && queue === waveQueue) await extendWave();
    const next = nextIndex();
    if (next !== null) play(next);
  } catch {
    started = false;
  } finally {
    advancing = false;
  }
}

async function startWave() {
  say('Настраиваю волну…');
  await extending?.catch(() => {});
  waveQueue = [];
  await extendWave();
  if (!waveQueue.length) return say('Волна пока пуста');
  report();
  started = false;
  queue = waveQueue;
  history = [];
  index = -1;
  play(0);
}

$('waveButton').onclick = () => view('wave');
$('waveStart').onclick = () => (queue === waveQueue && index >= 0 ? run('toggle') : startWave());
['mood', 'diversity', 'language'].forEach((id) => {
  $(id).onchange = async () => {
    await run('wave_settings', { mood: $('mood').value, diversity: $('diversity').value, language: $('language').value });
    await startWave();
  };
});

// Likes, playlists, shuffle and repeat
let liked = new Set(), history = [], shuffle = false, repeat = 'off';

function showLike() {
  const t = queue[index];
  const on = t?.ext ? localLikes.some((x) => sameTrack(x, t.ext)) : liked.has(t?.id);
  $('like').textContent = on ? '♥' : '♡';
  for (const li of $('tracks').children) {
    const heart = !li.dataset.id?.startsWith('ext:') && li.querySelector('button.fav');
    if (heart) paintHeart(heart, liked.has(li.dataset.id));
  }
}

// The wave keeps its own order, so shuffle and "repeat all" apply to lists only.
function nextIndex() {
  const last = queue.length - 1;
  if (queue === waveQueue) return index < last ? index + 1 : null;
  if (!shuffle) {
    if (index < last) return index + 1;
    return repeat === 'all' && queue.length ? 0 : null;
  }
  const others = [...queue.keys()].filter((i) => i !== index);
  const played = new Set(history);
  let fresh = others.filter((i) => !played.has(i));
  if (!fresh.length && repeat === 'all') {
    history = [];
    fresh = others;
  }
  return fresh.length ? fresh[Math.floor(Math.random() * fresh.length)] : null;
}

$('like').onclick = async () => {
  const id = queue[index]?.id;
  if (!id) return;
  if (queue[index].ext) { toggleLocal(queue[index].ext); return showLike(); }
  const add = !liked.has(id);
  await run('mark', { list: 'likes', id, add });
  if (add) liked.add(id); else liked.delete(id);
  showLike();
};
$('dislike').onclick = async () => {
  const id = queue[index]?.id;
  if (!id) return;
  if (queue[index].ext) return advance();
  await run('mark', { list: 'dislikes', id, add: true });
  liked.delete(id);
  advance();
};
$('shuffle').onclick = () => { shuffle = !shuffle; $('shuffle').classList.toggle('on', shuffle); };
$('repeat').onclick = () => {
  repeat = { off: 'all', all: 'one', one: 'off' }[repeat];
  $('repeat').textContent = repeat === 'one' ? '↻1' : '↻';
  $('repeat').classList.toggle('on', repeat !== 'off');
};
$('chart').onclick = () => show('chart');
$('playlists').onclick = async () => {
  view('list');
  const mine = generation;
  $('head').hidden = true;
  const lists = await run('playlists');
  if (mine !== generation) return;
  say(lists.length ? '' : 'Плейлистов нет');
  $('tracks').replaceChildren(...lists.map((p) => {
    const li = document.createElement('li');
    li.append(el('div', 'row', picture(p.cover), el('span', 'title', p.title), `треков: ${p.count}`));
    li.onclick = () => show('playlist', { kind: p.kind });
    return li;
  }));
};

// Субтитры
let lines = [], activeLine = -1, lyricsFor = null;

// "[01:02.50] text" lines become {time, text}; text without timestamps stays untimed.
function parseLyrics(text) {
  const timed = [...text.matchAll(/^\[(\d+):(\d+(?:\.\d+)?)\] ?(.*)$/gm)]
    .map((m) => ({ time: Number(m[1]) * 60 + Number(m[2]), text: m[3] || '♪' }));
  return timed.length ? timed : text.split('\n').map((line) => ({ time: null, text: line }));
}

let lyricsTimer = null;
let lastSyncPos = 0;
let lastSyncTime = 0;
let activeWords = [];

function getSmoothPosition() {
  const paused = $('toggle').dataset.paused === 'true';
  if (paused || loading || ended) return position;
  const elapsed = (performance.now() - lastSyncTime) / 1000;
  return lastSyncPos + Math.min(elapsed, 1.25);
}

// Small differences from the player are eased in, so the words never jerk back and forth.
function syncClock(actual) {
  const predicted = getSmoothPosition();
  const drift = actual - predicted;
  lastSyncPos = Math.abs(drift) > 0.3 ? actual : predicted + drift * 0.15;
  lastSyncTime = performance.now();
}

// Seconds by which the words run ahead (+) or behind (−); set in the settings.
let lyricShift = 0;
try { lyricShift = Number(localStorage.getItem('lyricShift')) || 0; } catch {}
$('lyricShift').value = lyricShift;
const showShift = () => { $('lyricShiftValue').textContent = `${lyricShift > 0 ? '+' : ''}${lyricShift.toFixed(1)} с`; };
showShift();
$('lyricShift').oninput = () => {
  lyricShift = Number($('lyricShift').value);
  try { localStorage.setItem('lyricShift', String(lyricShift)); } catch {}
  showShift();
};

function centerActiveLyric(node, instant = false) {
  const container = $('lyrics');
  if (!container || !node) return;
  // On the phone the current line stays a little above the middle.
  const above = android ? (container.clientHeight - node.offsetHeight) * 0.4 : (container.clientHeight - node.offsetHeight) / 2;
  // offsetTop counts from <main>, so the list's own place in it is taken away.
  const targetTop = Math.max(0, node.offsetTop - container.offsetTop - above);
  if (Math.abs(container.scrollTop - targetTop) < 2) return;
  container.scrollTo({
    top: targetTop,
    behavior: instant ? 'auto' : 'smooth',
  });
}

function clearWordStates(words) {
  for (let w = 0; w < words.length; w++) {
    words[w].span.classList.remove('word-active', 'sung');
    words[w].state = 0;
  }
}

function stopLyricsLoop() {
  if (lyricsTimer) {
    clearTimeout(lyricsTimer);
    lyricsTimer = null;
  }
}

// Redraws every frame while the words are on screen and the track plays.
function scheduleLyricsTick() {
  stopLyricsLoop();
  if (document.hidden || current !== 'lyrics' || queue[index]?.id !== lyricsFor) return;
  if ($('toggle').dataset.paused === 'true' || loading || ended) return;
  // Twenty times a second is enough for words and much easier on a phone than every frame.
  lyricsTimer = setTimeout(() => {
    lyricsTimer = null;
    highlight(false);
    scheduleLyricsTick();
  }, 50);
}

async function showLyrics() {
  stopLyricsLoop();
  const t = queue[index];
  lines = [];
  activeLine = -1;
  activeWords = [];
  lyricsFor = t?.id ?? null;
  const note = (text) => $('lyrics').replaceChildren(el('p', 'lyric-note', text));
  if (!t) return note('Сначала включите трек');
  note('Загрузка…');
  let text;
  try { text = await invoke('lyrics', { id: t.id }); }
  catch (e) { return lyricsFor === t.id && note(String(e)); }
  if (lyricsFor !== t.id) return;
  if (!text) return note('Для этого трека нет текста');
  lines = parseLyrics(text);
  const words = lines.map((line) => String(line.text).trim().split(/\s+/).filter(Boolean));
  // When each word is sung is worked out on the Rust side.
  const times = await invoke('word_times', { lines: lines.map((line, i) => {
    const next = lines.slice(i + 1).find((l) => l.time !== null)?.time;
    const start = line.time ?? 0;
    return { words: words[i].join(' '), start, length: Math.max(0.5, next !== undefined ? next - start : 3.2) };
  }) }).catch(() => []);
  if (lyricsFor !== t.id) return;
  $('lyrics').replaceChildren(...lines.map((line, lineIdx) => {
    const p = el('p', line.time === null ? '' : 'timed');
    p.replaceChildren(...words[lineIdx].flatMap((word, wordIndex) => {
      const span = document.createElement('span');
      span.className = 'lyric-word';
      span.textContent = word;
      const [start, end] = times[lineIdx]?.[wordIndex] ?? [line.time ?? 0, line.time ?? 0];
      span.dataset.start = start;
      span.dataset.end = end;
      return wordIndex < words[lineIdx].length - 1 ? [span, document.createTextNode(' ')] : [span];
    }));
    if (line.time !== null) p.onclick = () => run('seek', { seconds: line.time });
    return p;
  }));
  highlight(true);
  scheduleLyricsTick();
}

function highlight(instant = false) {
  if (current !== 'lyrics' || queue[index]?.id !== lyricsFor) return;
  const nowPos = getSmoothPosition() + lyricShift;
  const i = lines.findLastIndex((line) => line.time !== null && line.time <= nowPos + 0.12);
  const lyricNodes = $('lyrics').children;

  if (i !== activeLine || instant) {
    // Clear stuck word highlights from the previous active line
    clearWordStates(activeWords);
    activeLine = i;
    for (let k = 0; k < lyricNodes.length; k++) {
      const node = lyricNodes[k];
      // Blur is costly on phones, so only the lines around the current one get it.
      node.classList.toggle('near', Math.abs(k - Math.max(i, 0)) <= 3);
      if (k === i) {
        node.classList.add('active');
        node.classList.remove('past', 'next');
      } else if (i >= 0 && k < i) {
        node.classList.add('past');
        node.classList.remove('active', 'next');
      } else if (i >= 0 && k === i + 1) {
        node.classList.add('next');
        node.classList.remove('active', 'past');
      } else {
        node.classList.remove('active', 'past', 'next');
      }
    }
    activeWords = (i >= 0 && lyricNodes[i])
      ? [...lyricNodes[i].querySelectorAll('.lyric-word')].map((span) => ({
          span,
          s: Number(span.dataset.start),
          e: Number(span.dataset.end),
          state: 0,
        }))
      : [];
    if (i >= 0) centerActiveLyric(lyricNodes[i], instant);
  }

  for (let w = 0; w < activeWords.length; w++) {
    const item = activeWords[w];
    const nextState = nowPos >= item.e ? 2 : (nowPos >= item.s ? 1 : 0);
    if (nextState !== item.state) {
      item.state = nextState;
      item.span.classList.toggle('sung', nextState === 2);
      item.span.classList.toggle('word-active', nextState === 1);
    }
  }
}

$('lyricsButton').onclick = () => {
  if (current === 'lyrics') { stopLyricsLoop(); return view(queue === waveQueue ? 'wave' : 'list'); }
  view('lyrics');
  showLyrics();
  clearTimeout(statusTimer);
  pollStatus();
};

// Equalizer
let eq = { preset: 'off', gains: [...PRESETS.off] };
try {
  const saved = JSON.parse(localStorage.getItem('eq'));
  if (saved?.gains?.length === 10) eq = saved;
} catch {}
let eqFrame = false;
const applyEq = () => {
  try { localStorage.setItem('eq', JSON.stringify(eq)); } catch {}
  if (eqFrame) return;
  eqFrame = true;
  requestAnimationFrame(() => {
    eqFrame = false;
    run('set_eq', { gains: eq.gains });
  });
};
[...Object.keys(PRESETS), 'custom'].forEach((name) => $('preset').add(new Option(name, name)));
const sliders = LABELS.map((text, i) => {
  const label = document.createElement('label');
  const span = document.createElement('span');
  const slider = Object.assign(document.createElement('input'), { type: 'range', min: -12, max: 12, step: 1 });
  span.textContent = text;
  slider.oninput = () => { eq.gains[i] = Number(slider.value); eq.preset = $('preset').value = 'custom'; applyEq(); };
  label.append(span, slider);
  $('bands').append(label);
  return slider;
});
const syncEq = () => { $('preset').value = eq.preset; sliders.forEach((s, i) => { s.value = eq.gains[i]; }); };
$('preset').onchange = () => {
  eq.preset = $('preset').value;
  if (PRESETS[eq.preset]) eq.gains = [...PRESETS[eq.preset]];
  syncEq();
  applyEq();
};
syncEq();
applyEq();

// Poll sequentially: a slow IPC response must never create overlapping status calls.
let statusTimer = null;
const setText = (node, text) => { if (node.textContent !== text) node.textContent = text; };
const setData = (node, key, value) => { if (node.dataset[key] !== value) node.dataset[key] = value; };
async function pollStatus() {
  try {
    const [now, paused, finished] = await invoke('status');
    setData($('toggle'), 'paused', String(paused || finished));
    document.body.classList.toggle('paused', paused || finished);
    const waving = !paused && !finished && queue[index]?.batch !== undefined;
    $('wave').classList.toggle('playing', waving);
    setText($('waveStart'), waving ? '⏸' : '▶');
    if (!loading) {
      syncClock(now);
      position = now;
      ended = finished;
      highlight();
      if (current === 'lyrics' && !lyricsTimer && !paused && !finished) scheduleLyricsTick();
      setText($('time'), clock(position));
      if (!seeking) {
        $('seek').value = position;
        paintSeek();
      }
      if (started && finished) {
        if (repeat === 'one') play(index);
        else advance();
      }
    }
  } catch (error) {
    // A transient IPC failure should not stop future status updates.
  } finally {
    statusTimer = setTimeout(pollStatus, document.hidden ? 2500 : (current === 'lyrics' ? 250 : document.body.classList.contains('low-power') ? 1600 : 1000));
  }
}
pollStatus();
document.addEventListener('visibilitychange', () => { if (document.hidden) { stopLyricsLoop(); } else { clearTimeout(statusTimer); pollStatus(); scheduleLyricsTick(); } });

const loadCss = async () => {
  const css = await invoke('custom_css');
  if ($('custom').textContent !== css) $('custom').textContent = css;
};
loadCss();

// The saved sign-in stays on disk: without a connection it is tried again, not asked for anew.
let offlineShown = false;
const restore = () => invoke('restore').then((name) => {
  if (name === null) $('loginForm').hidden = false;
  else signedIn(name);
}).catch((e) => {
  say(String(e));
  if (/40[13]|Токен/.test(String(e))) $('loginForm').hidden = false;
  else {
    // No connection: what is on the device still plays.
    if (!offlineShown && index < 0) { offlineShown = true; showOffline().catch(() => {}); }
    setTimeout(restore, 5000);
  }
});
restore();
