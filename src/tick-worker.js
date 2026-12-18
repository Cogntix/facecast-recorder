// Steady frame clock. Worker timers are not throttled when the window is minimised.
let timer = null;
self.onmessage = (e) => {
  const fps = (e.data && e.data.fps) || 30;
  if (timer) clearInterval(timer);
  timer = setInterval(() => self.postMessage(0), 1000 / fps);
};
