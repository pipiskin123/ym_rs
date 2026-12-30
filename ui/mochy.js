// Design switch and wallpapers. The chosen file stays on this device (IndexedDB).
(() => {
  const byId = (id) => document.getElementById(id);
  const root = document.documentElement;
  const look = { design: 'classic', scene: 'cover', dim: 45, glass: 18 };
  try { Object.assign(look, JSON.parse(localStorage.getItem('glass'))); } catch {}
  const save = () => { try { localStorage.setItem('glass', JSON.stringify(look)); } catch {} };
  if (look.design === 'glass') look.design = 'mochy';
  if (look.scene === 'aurora') look.scene = 'cover';
  const box = byId('wallpaper');
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  let file = null, address = '';

  const db = () => new Promise((ok, fail) => {
    const request = indexedDB.open('ymrs-glass', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('files');
    request.onsuccess = () => ok(request.result);
    request.onerror = () => fail(request.error);
  });
  async function store(mode, work) {
    const base = await db();
    return new Promise((ok, fail) => {
      const transaction = base.transaction('files', mode);
      const request = work(transaction.objectStore('files'));
      transaction.oncomplete = () => { base.close(); ok(request.result); };
      transaction.onerror = transaction.onabort = () => { base.close(); fail(transaction.error); };
    });
  }

  // A video wallpaper rests while the window is hidden or animations are off.
  function motion() {
    const video = box.querySelector('video');
    if (!video) return;
    if (document.hidden || calm.matches || document.body.classList.contains('still')) video.pause();
    else video.play().catch(() => {});
  }

  const picks = [...document.querySelectorAll('[data-design-pick]')];

  // The cover, blurred once into a small picture that is then only stretched.
  function soften(source) {
    const small = Object.assign(document.createElement('canvas'), { width: 24, height: 24 });
    const soft = Object.assign(document.createElement('canvas'), { width: 96, height: 96 });
    const art = new Image();
    art.onload = () => {
      small.getContext('2d').drawImage(art, 0, 0, 24, 24);
      const paint = soft.getContext('2d');
      paint.imageSmoothingQuality = 'high';
      paint.drawImage(small, -8, -8, 112, 112);
      // An average of shifted copies.
      for (let k = 0; k < 24; k++) {
        const angle = k * 2.4, far = 2 + (k % 4) * 2;
        paint.globalAlpha = 1 / (k + 2);
        paint.drawImage(small, -8 + Math.cos(angle) * far, -8 + Math.sin(angle) * far, 112, 112);
      }
    };
    art.src = source;
    return soft;
  }

  function draw() {
    const on = look.design === 'mochy';
    if (on) root.dataset.design = 'mochy'; else delete root.dataset.design;
    picks.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.designPick === look.design)));
    byId('mochyOptions').hidden = !on;
    byId('scene').value = look.scene;
    byId('dim').value = look.dim;
    box.style.setProperty('--dim', look.dim / 100);
    frost();
    box.replaceChildren();
    box.dataset.scene = look.scene;
    URL.revokeObjectURL(address);
    if (!on) return;
    if (look.scene === 'own' && file) {
      address = URL.createObjectURL(file);
      const video = file.type.startsWith('video/');
      const node = document.createElement(video ? 'video' : 'img');
      if (video) Object.assign(node, { muted: true, loop: true, playsInline: true });
      node.onerror = () => { byId('message').textContent = 'Этот файл не открывается. Попробуйте MP4, WebM, GIF, PNG или JPG'; };
      node.src = address;
      box.append(node);
      motion();
    } else if (look.scene === 'cover' && byId('cover').getAttribute('src')) {
      box.append(soften(byId('cover').src));
    } else {
      box.append(...[0, 1, 2].map(() => document.createElement('i')));
    }
  }

  // See-through panels over the wallpaper; zero turns them nearly solid again.
  function frost() {
    byId('glassBlur').value = look.glass;
    root.style.setProperty('--solid', `${Math.round(82 - look.glass * 1.2)}%`);
    if (look.design === 'mochy' && look.glass > 0) root.dataset.glass = ''; else delete root.dataset.glass;
  }
  byId('glassBlur').oninput = () => { look.glass = Number(byId('glassBlur').value); frost(); save(); };

  picks.forEach((b) => { b.onclick = () => { look.design = b.dataset.designPick; save(); draw(); }; });
  byId('scene').onchange = () => {
    look.scene = byId('scene').value;
    save(); draw();
    if (look.scene === 'own' && !file) byId('wallFile').click();
  };
  byId('dim').oninput = () => { look.dim = Number(byId('dim').value); box.style.setProperty('--dim', look.dim / 100); save(); };
  byId('wallFile').onchange = async () => {
    const chosen = byId('wallFile').files[0];
    if (!chosen) return;
    if (chosen.size > 150 * 1024 * 1024) { byId('message').textContent = 'Файл больше 150 МБ'; return; }
    file = chosen;
    look.scene = 'own';
    save(); draw();
    try { await store('readwrite', (files) => files.put(chosen, 'wall')); }
    catch { byId('message').textContent = 'Обои не сохранились: после перезапуска выберите файл снова'; }
  };
  document.addEventListener('visibilitychange', motion);
  calm.addEventListener('change', motion);
  new MutationObserver(motion).observe(document.body, { attributes: true, attributeFilter: ['class'] });

  new MutationObserver(() => { if (look.scene === 'cover') draw(); }).observe(byId('cover'), { attributes: true, attributeFilter: ['src'] });

  draw();
  store('readonly', (files) => files.get('wall')).then((saved) => { if (saved) { file = saved; draw(); } }).catch(() => {});
})();
