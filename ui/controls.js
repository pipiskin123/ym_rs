// Seeking, hotkeys and player preferences.
(() => {
  let prefs = { step: 10, motionOff: false, effectsOff: false, lowPower: false, lyricSize: 28, coverAnim: 'theme' };
  try { Object.assign(prefs, JSON.parse(localStorage.getItem('prefs'))); } catch {}
  const apply = () => {
    $('step').value = prefs.step;
    $('coverAnim').value = prefs.coverAnim;
    document.body.dataset.cover = prefs.coverAnim;
    $('motionOff').checked = prefs.motionOff;
    $('effectsOff').checked = prefs.effectsOff;
    $('lowPower').checked = prefs.lowPower;
    $('lyricSize').value = prefs.lyricSize;
    $('back').textContent = `−${prefs.step}`;
    $('fwd').textContent = `+${prefs.step}`;
    document.body.classList.toggle('still', prefs.motionOff || prefs.lowPower);
    document.body.classList.toggle('low-power', prefs.lowPower);
    document.body.classList.toggle('effects-off', prefs.effectsOff || prefs.lowPower);
    $('lyrics').style.fontSize = `${prefs.lyricSize}px`;
  };
  ['step', 'motionOff', 'effectsOff', 'lowPower', 'lyricSize', 'coverAnim'].forEach((id) => {
    $(id).oninput = () => {
      const c = $(id);
      prefs[id] = c.type === 'checkbox' ? c.checked : (id === 'coverAnim' ? c.value : Number(c.value));
      try { localStorage.setItem('prefs', JSON.stringify(prefs)); } catch {}
      apply();
    };
  });

  const seek = $('seek');
  const duration = () => (queue[index]?.duration_ms ?? 0) / 1000;
  async function jump(seconds) {
    if (!duration()) return;
    const to = Math.min(Math.max(seconds, 0), duration() - 1);
    seeking = true;
    position = to;
    seek.value = to;
    $('time').textContent = clock(to);
    paintSeek();
    try { await run('seek', { seconds: to }); } finally { seeking = false; }
  }
  $('back').onclick = () => jump(position - prefs.step);
  $('fwd').onclick = () => jump(position + prefs.step);
  seek.addEventListener('input', () => { $('time').textContent = clock(Number(seek.value)); paintSeek(); });
  $('seekBox').onmousemove = (e) => {
    const box = seek.getBoundingClientRect();
    const part = Math.min(Math.max((e.clientX - box.left) / box.width, 0), 1);
    $('tip').hidden = !duration();
    $('tip').textContent = clock(part * duration());
    $('tip').style.left = `${part * 100}%`;
  };
  $('seekBox').onmouseleave = () => { $('tip').hidden = true; };
  $('seekBox').onwheel = (e) => { e.preventDefault(); jump(position - Math.sign(e.deltaY) * prefs.step); };

  let muted = null;
  const volume = (value) => {
    $('volume').value = value;
    $('volume').oninput();
  };
  document.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.target.matches('textarea, select, input:not([type=range], [type=checkbox])')) return;
    const v = Number($('volume').value);
    const actions = {
      Space: () => $('toggle').click(),
      ArrowLeft: () => (e.shiftKey ? $('prev').click() : jump(position - prefs.step)),
      ArrowRight: () => (e.shiftKey ? $('next').click() : jump(position + prefs.step)),
      ArrowUp: () => volume(v + 0.05),
      ArrowDown: () => volume(v - 0.05),
      KeyM: () => { if (v) { muted = v; volume(0); } else volume(muted ?? 0.8); },
    };
    const digit = /^Digit(\d)$/.exec(e.code);
    const action = actions[e.code] ?? (digit && (() => jump((duration() * digit[1]) / 10)));
    if (!action) return;
    e.preventDefault();
    action();
  });

  // Messages float over the page and fade away, so the layout never jumps.
  let timer;
  new MutationObserver(() => {
    clearTimeout(timer);
    timer = setTimeout(() => say(''), 4000);
  }).observe($('message'), { childList: true });
  paintSeek();
  apply();
})();
