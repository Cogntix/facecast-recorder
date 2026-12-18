// Full-screen overlay: drag a rectangle; result goes back to the main process in CSS pixels.
const sel = document.getElementById('sel');
const size = document.getElementById('size');
const help = document.getElementById('help');
let start = null, rect = null;
const dpr = window.devicePixelRatio || 1;

window.addEventListener('mousedown', (e) => {
  if (e.button !== 0) return;
  start = { x: e.clientX, y: e.clientY };
  help.style.display = 'none';
  sel.style.display = size.style.display = 'block';
  update(e);
});
window.addEventListener('mousemove', (e) => { if (start) update(e); });
window.addEventListener('mouseup', () => {
  if (!start) return;
  start = null;
  fc.regionDone(rect);
});
window.addEventListener('keydown', (e) => { if (e.key === 'Escape') fc.regionDone(null); });
window.addEventListener('contextmenu', () => fc.regionDone(null));

function update(e) {
  const x = Math.min(start.x, e.clientX), y = Math.min(start.y, e.clientY);
  const w = Math.abs(e.clientX - start.x), h = Math.abs(e.clientY - start.y);
  rect = { x, y, w, h };
  Object.assign(sel.style, { left: x + 'px', top: y + 'px', width: w + 'px', height: h + 'px' });
  size.textContent = `${Math.round(w * dpr)} × ${Math.round(h * dpr)}`;
  Object.assign(size.style, { left: x + 'px', top: Math.max(0, y - 26) + 'px' });
}
