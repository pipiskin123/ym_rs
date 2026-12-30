// The beat of what is playing, from 0 to 1, for the backgrounds.
let beatLevel = 0;
(() => {
  let asking = false, sent = '';
  setInterval(async () => {
    // Playing something else: the wave screen then offers to switch to the wave.
    document.body.classList.toggle('other-queue', index >= 0 && queue !== waveQueue);

    const shown = !document.hidden && $('toggle').dataset.paused === 'false'
      && (current === 'wave' || document.body.classList.contains('player-open') || (!lite && document.documentElement.dataset.design === 'mochy'))
      && !document.body.classList.contains('still') && !document.body.classList.contains('low-power');
    if (asking) return;
    // The hits are found on the C++ side; here they are only shown.
    if (shown) {
      asking = true;
      beatLevel = (await invoke('beat', { paused: false }).catch(() => null))?.pulse ?? 0;
      asking = false;
    } else beatLevel = beatLevel < .01 ? 0 : beatLevel * .78;
    const value = beatLevel.toFixed(2);
    if (value === sent) return;
    sent = value;
    for (const id of ['wallpaper', 'player', 'wave']) $(id)?.style.setProperty('--beat', value);
  }, 55);
})();
