// "Моя волна" screen: soft animated cloud, current cover and the column of picks.
(() => {
  const canvas = $('vibeCanvas');

  // The play button also starts the wave when nothing has been chosen yet.
  $('toggle').onclick = () => (index < 0 ? startWave() : run('toggle'));

  // Current cover under the title; it opens the album.
  const cover = $('waveCover');
  new MutationObserver(() => {
    const t = queue[index];
    cover.hidden = !t?.cover;
    if (!t?.cover) return;
    const img = cover.firstElementChild;
    img.src = sized(t.cover, 200);
    img.onload = () => { cover.classList.remove('swap'); void cover.offsetWidth; cover.classList.add('swap'); };
    cover.onclick = () => t.album && openPage('album', t.album.id);
  }).observe($('now'), { childList: true });

  // Picks: only real data from the account and the chart.
  const feed = $('feed');
  function item(art, caption, title, action) {
    const button = el('button', 'pick', art, el('small', '', caption), el('span', '', title));
    button.type = 'button';
    button.onclick = action;
    button.style.setProperty('--n', feed.children.length);
    feed.append(button);
    return button;
  }
  function shake() {
    feed.replaceChildren();
    item(el('i', 'spark'), '', 'Встряхнуть Мою волну', () => startWave()).classList.add('shake');
  }
  async function fill() {
    const [lists, chart] = await Promise.all([
      invoke('playlists').catch(() => []),
      invoke('chart').catch(() => []),
    ]);
    shake();
    lists.slice(0, 5).forEach((p) => item(picture(p.cover, 200), 'Плейлист', p.title, () => show('playlist', { kind: p.kind })));
    chart.slice(0, 10).forEach((t, i) => item(picture(t.cover, 200), `Чарт · ${i + 1} место`, t.title, () => {
      queue = chart;
      history = [];
      play(i);
    }));
  }
  shake();
  const greet = () => {
    $('me').hidden = false;
    $('me').firstElementChild.textContent = String(window.userName).slice(0, 1).toUpperCase();
    $('me').lastElementChild.textContent = window.userName;
    fill();
  };
  // Sign-in may finish before this script has loaded.
  document.addEventListener('signedin', greet);
  if (window.userName !== undefined) greet();

  // The cloud. It is blurry by nature, so it is drawn at 40% size and stretched.
  const gl = canvas.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: false, powerPreference: 'low-power' });
  const fallback = () => canvas.classList.add('shader-fallback');
  if (!gl) return fallback();
  const vertex = 'attribute vec2 p; void main(){ gl_Position = vec4(p, 0., 1.); }';
  const fragment = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform vec2 res; uniform float t, energy, warp; uniform float bass; uniform vec3 outer, inner;
float hash(vec2 p){ p = fract(p * vec2(.3183, .3678)) * 17.; return fract(p.x * p.y * (p.x + p.y)); }
float noise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + 1.), f.x), f.y); }
float fbm(vec2 p){ return .55 * noise(p) + .3 * noise(p * 2.1 + 5.2) + .15 * noise(p * 4.3 + 1.7); }
float cloud(vec2 p, vec2 c, vec2 r, float seed){
  vec2 q = p + warp * (vec2(fbm(p * 2.6 + seed + t * .23), fbm(p * 2.6 - seed - t * .19)) - .5);
  float d = length((q - c) / r);
  return smoothstep(1.35, .25, d);
}
void main(){
  vec2 p = (gl_FragCoord.xy - .5 * res) / min(res.x, res.y);
  p.y -= .06;
  float beat = 1. + energy * (.045 * sin(t * 5.) + .025 * sin(t * 8.3));
  p /= beat + .2 * bass;
  float a = cloud(p, vec2(-.05 + .07 * sin(t * .41), .03 * cos(t * .53)), vec2(.50, .30), 1.3);
  float b = cloud(p, vec2(.17 * cos(t * .37 + 1.), .02 + .09 * sin(t * .47)), vec2(.27, .22), 7.1);
  float c = cloud(p, vec2(-.20 + .1 * sin(t * .29 + 2.), -.06 + .07 * cos(t * .61)), vec2(.22, .17), 3.9);
  vec3 col = mix(outer * .55, outer, a);
  col = mix(col, mix(outer, inner, .45), c * .8);
  col = mix(col, inner, b * b * (3. - 2. * b));
  float alpha = clamp(max(max(a, b), c * .8) * (.82 + .18 * energy + .35 * bass), 0., 1.);
  alpha *= smoothstep(.95, .45, length(p * vec2(.8, 1.15)));
  vec2 uv = gl_FragCoord.xy / res;
  vec2 edge = smoothstep(0., .2, min(uv, 1. - uv));
  alpha *= edge.x * edge.y;
  gl_FragColor = vec4(col * alpha, alpha);
}`;
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return fallback();
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const u = Object.fromEntries(['res', 't', 'energy', 'bass', 'warp', 'outer', 'inner'].map((n) => [n, gl.getUniformLocation(program, n)]));

  // A chosen mood has its own colours; "any mood" follows the theme.
  const PALETTES = {
    active: [[0.95, 0.08, 0.3], [1, 0.62, 0.02]], fun: [[0.9, 0.1, 0.55], [1, 0.9, 0.15]],
    calm: [[0.15, 0.3, 0.9], [0.2, 0.85, 0.78]], sad: [[0.28, 0.18, 0.75], [0.65, 0.5, 1]],
  };
  const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255 || 0);
  let themeColors;
  const readTheme = () => {
    const style = getComputedStyle(document.documentElement);
    themeColors = ['--cloud-1', '--cloud-2'].map((v) => rgb(style.getPropertyValue(v).trim()));
  };
  readTheme();
  new MutationObserver(readTheme).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'style'] });
  new MutationObserver(readTheme).observe($('custom'), { childList: true });
  const select = $('visualizerMode');
  try { select.value = localStorage.getItem('visualizerMode') || 'classic'; } catch {}

  let timer = null, last = performance.now(), phase = 4, energy = 0;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const calm = () => reduced.matches || document.body.classList.contains('still');
  let cssWidth = 1, cssHeight = 1;
  function draw() {
    timer = null;
    if (document.hidden || $('wave').hidden) return;
    const now = performance.now(), dt = Math.min((now - last) / 1000, 0.1);
    last = now;
    const playing = $('wave').classList.contains('playing') ? 1 : 0;
    energy += (playing - energy) * Math.min(dt * 2.5, 1);
    if (!calm()) phase += dt * (0.45 + 0.75 * energy + 2.2 * beatLevel);
    const w = Math.max(1, Math.round(cssWidth * 0.4)), h = Math.max(1, Math.round(cssHeight * 0.4));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; gl.viewport(0, 0, w, h); }
    const [outer, inner] = PALETTES[$('mood').value] ?? themeColors;
    gl.uniform2f(u.res, w, h);
    gl.uniform1f(u.t, phase);
    gl.uniform1f(u.energy, calm() ? 0 : energy);
    gl.uniform1f(u.bass, calm() ? 0 : beatLevel);
    gl.uniform1f(u.warp, select.value === 'fluid' ? 0.55 : 0.3);
    gl.uniform3fv(u.outer, outer);
    gl.uniform3fv(u.inner, inner);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    // Motion off, or silence in a background window: keep the last frame and stop.
    if (calm() || (!playing && !document.hasFocus())) return;
    // The phone gets a slower picture, which keeps it cool.
    timer = setTimeout(() => requestAnimationFrame(draw), !playing ? (android ? 250 : 100) : !document.hasFocus() ? 100 : android || lite ? 50 : 33);
  }
  const wake = () => { if (timer === null) { last = performance.now(); timer = 0; requestAnimationFrame(draw); } };
  select.addEventListener('change', () => { try { localStorage.setItem('visualizerMode', select.value); } catch {} });
  document.addEventListener('visibilitychange', wake);
  new MutationObserver(wake).observe($('wave'), { attributes: true, attributeFilter: ['hidden', 'class'] });
  new ResizeObserver(() => { cssWidth = canvas.clientWidth; cssHeight = canvas.clientHeight; wake(); }).observe(canvas);
  window.addEventListener('focus', wake);
  new MutationObserver(wake).observe(document.body, { attributes: true, attributeFilter: ['class'] });
  new MutationObserver(wake).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'style'] });
  new MutationObserver(wake).observe($('custom'), { childList: true });
  [select, $('mood')].forEach((s) => s.addEventListener('change', wake));
  wake();
})();
