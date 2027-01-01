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
  const VIEW = { width: 2.1, bottom: .85, top: 4.25 };
  const SEAT = (VIEW.top - 1.55) / (VIEW.top - VIEW.bottom);
  canvas.width = 132;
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
      [gl.VERTEX_SHADER, `attribute vec3 p, n, k; uniform mat4 bone, view; varying vec3 colour;
        void main() {
          vec3 normal = normalize((view * bone * vec4(n, 0.)).xyz);
          colour = k * (.62 + .38 * abs(dot(normal, normalize(vec3(-.35, .45, .82)))));
          gl_Position = view * bone * vec4(p, 1.);
        }`],
      [gl.FRAGMENT_SHADER, 'precision mediump float; varying vec3 colour; void main() { gl_FragColor = vec4(colour, 1.); }'],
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
    const where = ['p', 'n', 'k'].map((name) => gl.getAttribLocation(program, name));
    const parts = PET_MODEL.map(({ bone, color, v }) => {
      const raw = new Int16Array(Uint8Array.from(atob(v), (c) => c.charCodeAt(0)).buffer);
      const data = new Float32Array(raw.length * 3);
      for (let t = 0; t < raw.length; t += 9) {
        const q = Array.from(raw.subarray(t, t + 9), (x) => x / 1000);
        const u = [q[3] - q[0], q[4] - q[1], q[5] - q[2]], w = [q[6] - q[0], q[7] - q[1], q[8] - q[2]];
        const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
        for (let i = 0; i < 3; i++) data.set([...q.slice(i * 3, i * 3 + 3), ...n, ...color.map((c) => c / 255)], (t + i * 3) * 3);
      }
      const buffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      return { bone, buffer, count: raw.length / 3 };
    });
    const uniforms = { bone: gl.getUniformLocation(program, 'bone'), view: gl.getUniformLocation(program, 'view') };

    // Looks a little from above, without perspective. The model has Z up and faces -Y.
    const tilt = .17, c = Math.cos(tilt), s = Math.sin(tilt);
    const sx = 2 / VIEW.width, sy = 2 / (VIEW.top - VIEW.bottom), middle = (VIEW.top + VIEW.bottom) / 2;
    const view = new Float32Array([sx, 0, 0, 0, 0, s * sy, c * .25, 0, 0, c * sy, -s * .25, 0, 0, -middle * c * sy, middle * s * .25, 1]);

    return (bones) => {
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.uniformMatrix4fv(uniforms.view, false, view);
      for (const part of parts) {
        gl.bindBuffer(gl.ARRAY_BUFFER, part.buffer);
        where.forEach((at, i) => { gl.enableVertexAttribArray(at); gl.vertexAttribPointer(at, 3, gl.FLOAT, false, 36, i * 12); });
        gl.uniformMatrix4fv(uniforms.bone, false, bones[part.bone]);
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
    // A new track gets a wave of the hand.
    if (queue[index] !== greeted) { greeted = queue[index]; hello = calm ? 0 : 1.6; }
    hello = Math.max(hello - dt, 0);
    const wave = Math.min(hello * 3, (1.6 - hello) * 3, 1) * (hello > 0);

    const sway = Math.sin(t * 2.2) * .05 * swing;
    const body = multiply(move(0, 0, beat * .07), about(0, 0, 1.55, turn('z', gaze.x * .22), turn('y', sway), grow(1, 1, 1 + Math.sin(t * 2) * .008)));
    const head = multiply(body, about(0, 0, 2.27, turn('z', gaze.x * .6), turn('x', gaze.y * .3 + beat * .14), turn('y', gaze.x * .08 - sway * 2)));
    const blink = t % 4.3 < .13 ? .15 : 1;
    const bones = {
      body, head,
      eyes: multiply(head, about(0, 0, 2.53, move(gaze.x * .03, -.004, -gaze.y * .025), grow(1, 1, blink))),
      halo: multiply(move(0, 0, beat * .12 + Math.sin(t * 1.7) * .04), about(0, 0, 3.95, turn('y', -gaze.x * .12 + Math.sin(t * 1.3) * .06), turn('z', t * .5))),
      belt: multiply(body, about(0, 0, 2, move(0, 0, Math.sin(t * 2.4) * .06), turn('x', Math.sin(t * 1.1) * .1), turn('z', -t * .9))),
      armL: multiply(body, about(-.22, 0, 2.08, turn('x', Math.sin(t * 2.2) * .07 * swing))),
      armR: multiply(body, about(.22, 0, 2.08, turn('y', -wave * (1.7 + Math.sin(t * 13) * .25)), turn('x', -Math.sin(t * 2.2) * .07 * swing))),
    };
    for (const [side, x, phase] of [['L', -.2, 0], ['R', .2, Math.PI]]) {
      bones[`thigh${side}`] = about(x, 0, 1.55, turn('x', -1.45));
      bones[`shin${side}`] = multiply(bones[`thigh${side}`], about(x, 0, 1.08, turn('x', 1.45 + Math.sin(t * 3.1 + phase) * .45 * swing - beat * .15)));
    }
    draw(bones);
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
      if (document.body.classList.contains('player-open')) return (rect = seen('#plCover')) && [rect, 150, rect.width * .04];
      if (current === 'lyrics') return (rect = seen('#mini')) && [rect, 116, 90];
      if (current === 'wave' && (rect = seen('#waveCover img'))) return [rect, 112, -8];
      return (rect = seen('#mini')) && [rect, 86, 92];
    }
    if (current === 'lyrics' && (rect = seen('.np-art'))) return [rect, 190, rect.width * .02];
    if (current === 'wave' && (rect = seen('#waveCover img'))) return [rect, 140, -12];
    return (rect = seen('#cover')) && [rect, 92, -6];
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
