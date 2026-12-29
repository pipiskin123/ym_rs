// Appearance settings: theme, colors, shape and a CSS editor.
(() => {
  const core = window.__TAURI__.core;
  const byId = (id) => document.getElementById(id);
  const root = document.documentElement;
  const VARS = ['--bg', '--panel', '--text', '--accent', '--cloud-1', '--cloud-2', '--radius'];
  let look = { theme: 'ym', overrides: {} };
  try {
    const saved = JSON.parse(localStorage.getItem('look'));
    if (saved?.theme && saved.overrides) look = saved;
  } catch {}

  const save = () => { try { localStorage.setItem('look', JSON.stringify(look)); } catch {} };
  const controls = [...document.querySelectorAll('[data-var]')];

  // The list is read from the stylesheets, so themes written by the user appear too.
  function themes() {
    const found = new Map();
    for (const sheet of document.styleSheets) {
      let rules = [];
      try { rules = sheet.cssRules; } catch {}
      for (const rule of rules) {
        const id = /data-theme="?([\w-]+)"?\]/.exec(rule.selectorText ?? '')?.[1];
        const name = id && rule.style.getPropertyValue('--name').trim().replace(/^["']|["']$/g, '');
        if (name) found.set(id, name);
      }
    }
    return found;
  }

  function apply() {
    const known = themes();
    byId('theme').replaceChildren(...[...known].map(([id, name]) => new Option(name, id)));
    root.dataset.theme = look.theme;
    byId('theme').value = look.theme;
    VARS.forEach((name) => root.style.removeProperty(name));
    const mine = look.overrides[look.theme] ?? {};
    Object.entries(mine).forEach(([name, value]) => { if (VARS.includes(name)) root.style.setProperty(name, value); });
    const computed = getComputedStyle(root);
    controls.forEach((c) => {
      const value = computed.getPropertyValue(c.dataset.var).trim();
      c.value = c.type === 'range' ? parseFloat(value) : value;
    });
  }

  controls.forEach((c) => {
    c.oninput = () => {
      const value = c.value + (c.dataset.unit ?? '');
      (look.overrides[look.theme] ??= {})[c.dataset.var] = value;
      root.style.setProperty(c.dataset.var, value);
      save();
    };
  });
  byId('theme').onchange = () => { look.theme = byId('theme').value; apply(); save(); };
  byId('reset').onclick = () => { delete look.overrides[look.theme]; apply(); save(); };
  // Writes the current look into the CSS editor as a new theme.
  byId('newTheme').onclick = () => {
    const computed = getComputedStyle(root);
    let n = 1;
    while (themes().has(`my${n}`) || byId('css').value.includes(`"my${n}"`)) n++;
    const names = [...VARS, '--on-accent', '--btn-radius'];
    const body = names.map((v) => `  ${v}: ${computed.getPropertyValue(v).trim()};`).join('\n');
    byId('css').value = `${byId('css').value.trim()}\n\n:root[data-theme="my${n}"] {\n  --name: "Моя тема ${n}";\n${body}\n}\n`.trimStart();
    look.theme = `my${n}`;
    byId('saveCss').click();
  };
  // User CSS arrives after start and changes on save.
  new MutationObserver(() => { apply(); save(); }).observe(byId('custom'), { childList: true });

  const panel = byId('settings');
  const close = () => { panel.hidden = true; };
  byId('settingsButton').onclick = async () => {
    panel.hidden = !panel.hidden;
    if (!panel.hidden) {
      byId('css').value = await core.invoke('custom_css');
      byId('closeSettings').focus();
    }
  };
  byId('closeSettings').onclick = close;
  panel.addEventListener('click', (event) => { if (event.target === panel) close(); });
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && !panel.hidden) close(); });
  byId('saveCss').onclick = async () => {
    try {
      await core.invoke('save_css', { css: byId('css').value });
      byId('custom').textContent = byId('css').value;
      byId('message').textContent = 'CSS сохранён';
    } catch (e) {
      byId('message').textContent = String(e);
    }
  };
  // UI font and scale are separate from theme colors and persist across launches.
  const uiPrefs = { font: 'system', scale: 100 };
  try { Object.assign(uiPrefs, JSON.parse(localStorage.getItem('uiPrefs')) || {}); } catch {}
  const fontStacks = {
    system: 'system-ui, -apple-system, "Segoe UI", sans-serif',
    rounded: '"Arial Rounded MT Bold", "Nunito", "Segoe UI", sans-serif',
    mono: '"Cascadia Code", "Consolas", "Liberation Mono", monospace',
    pixel: '"Minecraftia", "Monocraft", "Press Start 2P", "Courier New", monospace'
  };
  const applyUiPrefs = () => {
    root.dataset.font = uiPrefs.font;
    root.style.setProperty('--ui-scale', String(uiPrefs.scale / 100));
    byId('uiFont').value = uiPrefs.font;
    byId('uiScale').value = uiPrefs.scale;
    byId('uiScaleValue').textContent = `${uiPrefs.scale}%`;
  };
  byId('uiFont').onchange = () => {
    uiPrefs.font = byId('uiFont').value;
    root.style.setProperty('--ui-font', fontStacks[uiPrefs.font] || fontStacks.system);
    try { localStorage.setItem('uiPrefs', JSON.stringify(uiPrefs)); } catch {}
    applyUiPrefs();
  };
  byId('uiScale').oninput = () => {
    uiPrefs.scale = Number(byId('uiScale').value);
    try { localStorage.setItem('uiPrefs', JSON.stringify(uiPrefs)); } catch {}
    applyUiPrefs();
  };
  root.style.setProperty('--ui-font', fontStacks[uiPrefs.font] || fontStacks.system);


  // Audio quality is persisted locally and passed to the native player for each track.
  const audioQuality = byId('audioQuality');
  let savedAudioQuality = '192';
  try {
    const candidate = localStorage.getItem('audioQuality');
    if (['128', '192', '320'].includes(candidate)) savedAudioQuality = candidate;
  } catch {}
  audioQuality.value = savedAudioQuality;
  audioQuality.onchange = () => {
    savedAudioQuality = audioQuality.value;
    try { localStorage.setItem('audioQuality', savedAudioQuality); } catch {}
  };

  // Subtitle motion is independent from the selected color theme.
  const lyricAnim = byId('lyricAnim');
  let savedLyricAnim = 'karaoke';
  try { savedLyricAnim = localStorage.getItem('lyricAnim') || 'karaoke'; } catch {}
  const applyLyricAnim = () => {
    document.body.dataset.lyricAnim = savedLyricAnim;
    lyricAnim.value = savedLyricAnim;
  };
  lyricAnim.onchange = () => {
    savedLyricAnim = lyricAnim.value;
    try { localStorage.setItem('lyricAnim', savedLyricAnim); } catch {}
    applyLyricAnim();
  };
  applyLyricAnim();
  applyUiPrefs();
  apply();
})();
