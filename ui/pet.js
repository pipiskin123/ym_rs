// A small figure that sits on the cover and watches the words being sung.
(() => {
  const read = (key) => { try { return localStorage.getItem(key); } catch { return null; } };
  const write = (key, value) => { try { value === null ? localStorage.removeItem(key) : localStorage.setItem(key, value); return true; } catch { return false; } };
  let on = read('pet') !== 'off', own = read('petImage');

  const pet = document.createElement('div');
  pet.id = 'pet';
  pet.hidden = true;
  document.body.append(pet);
  // The figure is drawn small and stretched without smoothing, like on an old console.
  const canvas = document.createElement('canvas');
  const VIEW = { width: 1.8, bottom: -1.08, top: 1.55 };
  // How far down the canvas she sits: that line lies on the edge of the cover.
  const SEAT = (VIEW.top + .13) / (VIEW.top - VIEW.bottom);
  canvas.width = 198;
  canvas.height = Math.round(canvas.width * (VIEW.top - VIEW.bottom) / VIEW.width);
  const gl = canvas.getContext('webgl', { alpha: true, antialias: false });
  let draw = null;

  const multiply = (a, b) => {
    const out = new Float32Array(16);
    for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) out[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
    return out;
  };
  const move = (x, y, z) => new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]);
  const grow = (x, y, z) => new Float32Array([x, 0, 0, 0, 0, y, 0, 0, 0, 0, z, 0, 0, 0, 0, 1]);
  const turn = (axis, angle) => {
    const c = Math.cos(angle), s = Math.sin(angle), m = move(0, 0, 0);
    const [a, b] = { x: [1, 2], y: [2, 0], z: [0, 1] }[axis];
    m[a * 5] = m[b * 5] = c; m[a * 4 + b] = s; m[b * 4 + a] = -s;
    return m;
  };
  // Movements around a joint instead of around the feet.
  const about = (x, y, z, ...steps) => [...steps, move(-x, -y, -z)].reduce(multiply, move(x, y, z));

  function build() {
    const program = gl.createProgram();
    for (const [type, source] of [
      // Each vertex follows up to four bones; a bone is three rows of its matrix.
      [gl.VERTEX_SHADER, `attribute vec3 p, n; attribute vec2 uv; attribute vec4 j, w;
        uniform vec4 rows[${PET_MODEL.bones.length * 3}]; uniform mat4 view;
        varying vec2 at; varying float light;
        void main() {
          vec4 x = vec4(0.), y = vec4(0.), z = vec4(0.);
          for (int i = 0; i < 4; i++) {
            int b = int(j[i]) * 3;
            x += rows[b] * w[i]; y += rows[b + 1] * w[i]; z += rows[b + 2] * w[i];
          }
          vec4 v = vec4(p, 1.);
          vec3 normal = normalize(vec3(dot(x.xyz, n), dot(y.xyz, n), dot(z.xyz, n)));
          light = .8 + .35 * abs(dot(normal, normalize(vec3(-.35, .45, .82))));
          at = uv;
          gl_Position = view * vec4(dot(x, v), dot(y, v), dot(z, v), 1.);
        }`],
      [gl.FRAGMENT_SHADER, `precision mediump float; uniform sampler2D skin; varying vec2 at; varying float light;
        void main() {
          vec4 colour = texture2D(skin, at);
          if (colour.a < .5) discard;
          gl_FragColor = vec4(colour.rgb * light, 1.);
        }`],
    ]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
    gl.useProgram(program);
    gl.enable(gl.DEPTH_TEST);
    const layout = [['p', 3, 0], ['n', 3, 12], ['uv', 2, 24], ['j', 4, 32], ['w', 4, 48]]
      .map(([name, size, offset]) => [gl.getAttribLocation(program, name), size, offset]);
    const parts = PET_MODEL.meshes.map(({ texture, v }) => {
      const data = new Float32Array(Uint8Array.from(atob(v), (c) => c.charCodeAt(0)).buffer);
      const buffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      const skin = gl.createTexture(), picture = new Image();
      gl.bindTexture(gl.TEXTURE_2D, skin);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
      picture.onload = () => {
        gl.bindTexture(gl.TEXTURE_2D, skin);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, picture);
        for (const side of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, side, gl.NEAREST);
        wake();
      };
      picture.src = texture;
      return { buffer, skin, count: data.length / 16 };
    });
    const uniforms = { rows: gl.getUniformLocation(program, 'rows'), view: gl.getUniformLocation(program, 'view') };

    // Looks a little from above, without perspective.
    const tilt = .17, c = Math.cos(tilt), s = Math.sin(tilt);
    const sx = 2 / VIEW.width, sy = 2 / (VIEW.top - VIEW.bottom), middle = (VIEW.top + VIEW.bottom) / 2;
    const view = new Float32Array([sx, 0, 0, 0, 0, c * sy, -s * .3, 0, 0, -s * sy, -c * .3, 0, 0, -middle * c * sy, middle * s * .3, 1]);
    const rows = new Float32Array(PET_MODEL.bones.length * 12);

    // Takes a turn for some bones by name; each one carries the bones that hang from it.
    return (turns, lift) => {
      const moved = [];
      PET_MODEL.bones.forEach((bone, i) => {
        const up = bone.parent < 0 ? move(0, lift, 0) : moved[bone.parent];
        moved[i] = turns[bone.name] ? multiply(up, about(...bone.at, ...turns[bone.name])) : up;
        for (let r = 0; r < 3; r++) for (let k = 0; k < 4; k++) rows[i * 12 + r * 4 + k] = moved[i][k * 4 + r];
      });
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.uniformMatrix4fv(uniforms.view, false, view);
      gl.uniform4fv(uniforms.rows, rows);
      for (const part of parts) {
        gl.bindBuffer(gl.ARRAY_BUFFER, part.buffer);
        gl.bindTexture(gl.TEXTURE_2D, part.skin);
        for (const [where, size, offset] of layout) {
          gl.enableVertexAttribArray(where);
          gl.vertexAttribPointer(where, size, gl.FLOAT, false, 64, offset);
        }
        gl.drawArrays(gl.TRIANGLES, 0, part.count);
      }
    };
  }
  if (gl) draw = build();
  // A phone may take the graphics context away in the background; build it again when it returns.
  canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); draw = null; });
  canvas.addEventListener('webglcontextrestored', () => { draw = build(); wake(); });

  // Where she is looking now and where she wants to look, each from -1 to 1.
  const gaze = { x: 0, y: 0 }, aim = { x: 0, y: 0 };
  let playing = false, clockTime = 0, last = 0, hello = 0, greeted = null, timer = 0;

  function animate(now) {
    timer = 0;
    if (pet.hidden || own || !draw || document.hidden) return;
    const dt = Math.min((now - last) / 1000, .1);
    last = now;
    const calm = document.body.classList.contains('still');
    if (!calm) clockTime += dt;
    const t = clockTime, ease = Math.min(dt * 7, 1);
    gaze.x += (aim.x - gaze.x) * ease;
    gaze.y += (aim.y - gaze.y) * ease;
    const beat = calm ? 0 : beatLevel;
    const swing = playing && !calm ? 1 : .25;
    if (queue[index] !== greeted) { greeted = queue[index]; hello = calm ? 0 : 1.6; }
    hello = Math.max(hello - dt, 0);
    // A new track gets a wave of the hand.
    const wave = Math.max(Math.min(hello * 3, (1.6 - hello) * 3, 1), 0);
    const bow = 0;

    const sway = Math.sin(t * 2.2) * .045 * swing;
    const turns = {
      // Hips, back, neck and head. She turns towards the word being sung.
      'Bone': [turn('z', sway * .5)],
      'Bone.003': [turn('y', gaze.x * .2), turn('z', -sway), turn('x', Math.sin(t * 2) * .012 + bow * .22)],
      'Bone.001': [turn('y', gaze.x * .25), turn('x', gaze.y * .1 + beat * .05)],
      'Bone.002': [turn('y', gaze.x * .35), turn('x', gaze.y * .18 + beat * .12 + bow * .2), turn('z', -gaze.x * .08 + Math.sin(t * 1.1) * .03)],
      // Arms hang down to her sides and move a little.
      'Bone.005.L': [turn('z', -.28), turn('x', -.2 + Math.sin(t * 2.2) * .05 * swing)],
      'Bone.006.L': [turn('x', -.35 - beat * .08)],
      'Bone.005.R': [turn('z', .28 - wave * 1.75), turn('x', -.2 * (1 - wave) - Math.sin(t * 2.2) * .05 * swing)],
      'Bone.006.R': [turn('x', -.35 * (1 - wave) + beat * .05), turn('z', -wave * (.7 + Math.sin(t * 13) * .35))],
    };
    for (const [side, out, phase] of [['L', 1, 0], ['R', -1, Math.PI]]) {
      // Sitting: thighs forward, shins hang over the edge and swing.
      turns[`Bone.004.${side}.001`] = [turn('y', out * .06), turn('x', -1.5)];
      turns[`Bone.004.${side}.004`] = [turn('x', 1.42 + Math.sin(t * 3.1 + phase) * .42 * swing - beat * .14)];
      turns[`Bone.004.${side}.002`] = [turn('x', Math.sin(t * 3.1 + phase - .7) * .16 * swing)];
    }
    draw(turns, beat * .035);
    const slow = calm || lite || (linux && !fullEffects) || document.body.classList.contains('low-power');
    timer = setTimeout(() => requestAnimationFrame(animate), slow ? 90 : 40);
  }
  const wake = () => { if (!timer) { last = performance.now(); timer = 1; requestAnimationFrame(animate); } };

  const dress = () => {
    pet.classList.toggle('own', Boolean(own));
    pet.style.rotate = '';
    pet.replaceChildren(own ? Object.assign(document.createElement('img'), { src: own, alt: '' }) : canvas);
    wake();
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
      if (document.body.classList.contains('player-open')) return (rect = seen('#plCover')) && [rect, 140, rect.width * .04];
      if (current === 'lyrics') return (rect = seen('#mini')) && [rect, 110, 88];
      if (current === 'wave' && (rect = seen('#waveCover img'))) return [rect, 112, -8];
      return (rect = seen('#mini')) && [rect, 84, 92];
    }
    if (current === 'lyrics' && (rect = seen('.np-art'))) return [rect, 180, rect.width * .02];
    if (current === 'wave' && (rect = seen('#waveCover img'))) return [rect, 140, -12];
    return (rect = seen('#cover')) && [rect, 90, -6];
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
    // Her own picture can only lean; the figure turns her head and eyes.
    if (own || !draw) pet.style.rotate = `${(x * 9).toFixed(1)}deg`;
    else { aim.x = x; aim.y = y; }
  }

  setInterval(() => {
    if (document.hidden) return;
    const place = on && seat();
    pet.hidden = !place;
    if (!place) return;
    const [rect, height, inset] = place;
    const width = height * VIEW.width / (VIEW.top - VIEW.bottom);
    pet.style.width = `${width}px`;
    pet.style.height = `${height}px`;
    pet.style.left = `${Math.round(Math.max(0, Math.min(rect.right - width - inset, innerWidth - width)))}px`;
    pet.style.top = `${Math.round(Math.max(0, rect.top - height * (own ? .86 : SEAT)))}px`;
    playing = $('toggle').dataset.paused === 'false';
    wake();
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
  document.addEventListener('visibilitychange', wake);
})();
