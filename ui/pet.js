// A small figure that sits on the cover and watches the words being sung.
(() => {
  const read = (key) => { try { return localStorage.getItem(key); } catch { return null; } };
  const write = (key, value) => { try { value === null ? localStorage.removeItem(key) : localStorage.setItem(key, value); return true; } catch { return false; } };
  let on = read('pet') !== 'off', own = read('petImage');

  // Drawn for this app: a girl in headphones and a hoodie, legs hanging over the edge.
  const DRAWING = `<svg viewBox="0 0 100 130" aria-hidden="true">
    <g class="pet-leg"><path d="M39 90v25" /><ellipse cx="38" cy="118" rx="7" ry="4.5"/></g>
    <g class="pet-leg right"><path d="M61 90v25" /><ellipse cx="62" cy="118" rx="7" ry="4.5"/></g>
    <path class="pet-hoodie" d="M31 93q-3-31 19-33 22 2 19 33z"/>
    <path class="pet-arm" d="M36 70q-10 8-7 20M64 70q10 8 7 20"/>
    <circle class="pet-skin" cx="29" cy="90" r="4"/><circle class="pet-skin" cx="71" cy="90" r="4"/>
    <g class="pet-head">
      <path class="pet-hair" d="M22 48q-4-38 28-38t28 38q0 14-7 20l-6-6H35l-6 6q-7-6-7-20z"/>
      <ellipse class="pet-skin" cx="50" cy="43" rx="22" ry="20"/>
      <path class="pet-hair" d="M27 41q1-25 23-25t23 25q-12-2-18-13-8 12-28 13z"/>
      <g class="pet-eyes"><ellipse cx="41" cy="45" rx="3.4" ry="4.6"/><ellipse cx="59" cy="45" rx="3.4" ry="4.6"/></g>
      <path class="pet-mouth" d="M46 55q4 3 8 0"/>
      <path class="pet-band" d="M24 42q0-33 26-33t26 33"/>
      <rect class="pet-ear" x="18" y="36" width="10" height="18" rx="5"/><rect class="pet-ear" x="72" y="36" width="10" height="18" rx="5"/>
    </g></svg>`;

  const pet = document.createElement('div');
  pet.id = 'pet';
  pet.hidden = true;
  document.body.append(pet);
  const dress = () => {
    pet.classList.toggle('own', Boolean(own));
    pet.style.rotate = '';
    if (own) pet.replaceChildren(Object.assign(document.createElement('img'), { src: own, alt: '' }));
    else pet.innerHTML = DRAWING;
  };
  dress();

  const seen = (selector) => {
    const node = document.querySelector(selector);
    const rect = node?.getClientRects()[0];
    return rect && rect.width > 0 && rect.height > 0 ? rect : null;
  };

  // Where to sit now: [the edge's rectangle, figure height, distance from its right side].
  function seat() {
    if (!$('settings').hidden || index < 0) return null;
    let rect;
    if (android) {
      if (document.body.classList.contains('player-open')) return (rect = seen('#plCover')) && [rect, 110, rect.width * .06];
      if (current === 'lyrics') return (rect = seen('#mini')) && [rect, 84, 96];
      if (current === 'wave' && (rect = seen('#waveCover img'))) return [rect, 80, 0];
      return (rect = seen('#mini')) && [rect, 60, 96];
    }
    if (current === 'lyrics' && (rect = seen('.np-art'))) return [rect, 140, rect.width * .08];
    if (current === 'wave' && (rect = seen('#waveCover img'))) return [rect, 100, 0];
    return (rect = seen('#cover')) && [rect, 66, 0];
  }

  function look() {
    const word = current === 'lyrics' && (document.querySelector('#lyrics .word-active') || document.querySelector('#lyrics p.active'));
    const to = word ? word.getBoundingClientRect() : null;
    const from = pet.getBoundingClientRect();
    let x = 0, y = 0;
    if (to && to.height) {
      const dx = to.left + to.width / 2 - (from.left + from.width / 2);
      const dy = to.top + to.height / 2 - (from.top + from.height * .35);
      const far = Math.hypot(dx, dy) || 1;
      x = dx / far; y = dy / far;
    }
    // Her own picture can only lean; the drawn one moves her eyes and head.
    if (own) { pet.style.rotate = `${(x * 9).toFixed(1)}deg`; return; }
    pet.querySelector('.pet-eyes').style.translate = `${(x * 3.2).toFixed(1)}px ${(y * 3).toFixed(1)}px`;
    pet.querySelector('.pet-head').style.rotate = `${(x * 11 + (x < 0 ? -y : y) * 3).toFixed(1)}deg`;
  }

  setInterval(() => {
    if (document.hidden) return;
    const place = on && seat();
    pet.hidden = !place;
    if (!place) return;
    const [rect, height, inset] = place;
    const width = height * 100 / 130;
    pet.style.width = `${width}px`;
    pet.style.height = `${height}px`;
    pet.style.left = `${Math.round(Math.max(0, Math.min(rect.right - width - inset, innerWidth - width)))}px`;
    pet.style.top = `${Math.round(Math.max(0, rect.top - height * (own ? .86 : .7)))}px`;
    pet.classList.toggle('playing', $('toggle').dataset.paused === 'false');
    look();
  }, 120);

  $('petOn').checked = on;
  $('petOn').onchange = () => { on = $('petOn').checked; write('pet', on ? 'on' : 'off'); };
  $('petFile').onchange = async () => {
    const file = $('petFile').files[0];
    if (!file) return;
    try {
      const image = await createImageBitmap(file);
      const scale = Math.min(1, 320 / Math.max(image.width, image.height));
      const canvas = Object.assign(document.createElement('canvas'), { width: Math.round(image.width * scale), height: Math.round(image.height * scale) });
      canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
      own = canvas.toDataURL('image/png');
      say(write('petImage', own) ? 'Картинка поставлена' : 'Картинка слишком большая, после перезапуска вернётся стандартная');
      dress();
    } catch { say('Не получилось открыть картинку'); }
    $('petFile').value = '';
  };
  $('petReset').onclick = () => { own = null; write('petImage', null); dress(); };
})();
