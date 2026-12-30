// The beat of what is playing, from 0 to 1, for the backgrounds.
let beatLevel = 0;
(() => {
  let average = 0, asking = false, sent = '';
  setInterval(async () => {
    // Playing something else: the wave screen then offers to switch to the wave.
    document.body.classList.toggle('other-queue', index >= 0 && queue !== waveQueue);

    const shown = !document.hidden && $('toggle').dataset.paused === 'false'
      && (current === 'wave' || document.body.classList.contains('player-open') || document.documentElement.dataset.design === 'mochy')
      && !document.body.classList.contains('still') && !document.body.classList.contains('low-power');
    let low = 0;
    if (shown && !asking) {
      asking = true;
      const levels = await invoke('levels').catch(() => []);
      asking = false;
      low = ((levels?.[0] ?? 0) + (levels?.[1] ?? 0) + (levels?.[2] ?? 0) + (levels?.[3] ?? 0) + (levels?.[4] ?? 0)) / 5;
    } else if (asking) return;
    // A drum hit is a rise above the usual level; it fades out smoothly.
    const hit = Math.min(Math.max(low - average, 0) * 4 + low * .25, 1);
    average += (low - average) * .12;
    beatLevel = Math.max(hit, beatLevel * .78);
    if (beatLevel < .01) beatLevel = 0;
    const value = beatLevel.toFixed(2);
    if (value === sent) return;
    sent = value;
    for (const id of ['wallpaper', 'player', 'wave']) $(id)?.style.setProperty('--beat', value);
  }, 55);
})();
