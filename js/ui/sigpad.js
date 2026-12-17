// E-signature pad: draw with mouse, finger or stylus (or upload an image). Returns a small transparent PNG data URL.
import { h, modal, toast } from './dom.js';

function crop(cv) {
  const ctx = cv.getContext('2d'), { width: w, height: ht } = cv, d = ctx.getImageData(0, 0, w, ht).data;
  let x0 = w, y0 = ht, x1 = -1, y1 = -1;
  for (let y = 0; y < ht; y++) for (let x = 0; x < w; x++) if (d[(y * w + x) * 4 + 3] > 8) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  if (x1 < 0) return null;
  const pad = 6; x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad); x1 = Math.min(w - 1, x1 + pad); y1 = Math.min(ht - 1, y1 + pad);
  const out = document.createElement('canvas'), scale = Math.min(1, 480 / (x1 - x0 + 1));
  out.width = Math.max(1, Math.round((x1 - x0 + 1) * scale)); out.height = Math.max(1, Math.round((y1 - y0 + 1) * scale));
  out.getContext('2d').drawImage(cv, x0, y0, x1 - x0 + 1, y1 - y0 + 1, 0, 0, out.width, out.height);
  return out.toDataURL('image/png');
}

/** Opens the pad. onSave(dataUrl | '') is called with the new signature, or '' when removed. */
export function signaturePad({ title = 'E-signature', existing = '', onSave }) {
  const W = 760, H = 260;
  const cv = h('canvas', { width: W, height: H, style: { width: '100%', maxWidth: '620px', aspectRatio: W + '/' + H, background: '#fff', border: '1px dashed var(--line)', borderRadius: '8px', touchAction: 'none', cursor: 'crosshair' } });
  const ctx = cv.getContext('2d'); ctx.lineWidth = 3.2; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = '#14213D';
  let drawing = false, last = null, dirty = false;
  const pos = (e) => { const r = cv.getBoundingClientRect(); return { x: (e.clientX - r.left) * (W / r.width), y: (e.clientY - r.top) * (H / r.height) }; };
  cv.addEventListener('pointerdown', (e) => { drawing = true; last = pos(e); cv.setPointerCapture(e.pointerId); ctx.beginPath(); ctx.arc(last.x, last.y, 1.4, 0, 7); ctx.fillStyle = '#14213D'; ctx.fill(); dirty = true; e.preventDefault(); });
  cv.addEventListener('pointermove', (e) => { if (!drawing) return; const p = pos(e); ctx.beginPath(); ctx.moveTo(last.x, last.y); ctx.lineTo(p.x, p.y); ctx.stroke(); last = p; });
  const stop = () => { drawing = false; };
  cv.addEventListener('pointerup', stop); cv.addEventListener('pointercancel', stop);
  const clear = () => { ctx.clearRect(0, 0, W, H); dirty = false; };
  if (existing) { const im = new Image(); im.onload = () => { const s = Math.min(W / im.width, H / im.height, 1); ctx.drawImage(im, (W - im.width * s) / 2, (H - im.height * s) / 2, im.width * s, im.height * s); dirty = true; }; im.src = existing; }
  const upload = (file) => {
    if (!file) return; const r = new FileReader();
    r.onload = () => { const im = new Image(); im.onload = () => { clear(); const s = Math.min(W / im.width, H / im.height, 1); ctx.drawImage(im, (W - im.width * s) / 2, (H - im.height * s) / 2, im.width * s, im.height * s); dirty = true; }; im.src = r.result; };
    r.readAsDataURL(file);
  };
  modal({ title, body: h('div', { class: 'stack' }, h('div', { class: 'small muted' }, 'Sign inside the box with your mouse, finger or stylus. It is saved in the private Sheet with your settings and printed above your name.'), cv,
      h('div', { class: 'row' }, h('button', { class: 'btn-sm', onclick: clear }, 'Clear'),
        h('label', { class: 'btn btn-sm' }, 'Upload an image instead…', h('input', { type: 'file', accept: 'image/png,image/jpeg', class: 'hidden', onchange: (e) => upload(e.target.files[0]) })),
        existing ? h('button', { class: 'btn-sm btn-danger', onclick: () => { onSave(''); document.querySelector('.modal-back .modal-head button').click(); } }, 'Remove my e-signature') : null)),
    actions: [{ label: 'Cancel', onClick: (c) => c() }, { label: 'Save e-signature', class: 'btn-primary', onClick: (c) => {
      const url = dirty ? crop(cv) : null; if (!url) return toast('Sign in the box first.', true); onSave(url); c(); } }] });
}
