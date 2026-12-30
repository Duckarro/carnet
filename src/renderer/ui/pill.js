// Small floating bar at the bottom of the window for something that is going on (dictation, correction): what is
// happening and the buttons to act on it. One at a time.
//
// showPill({ iconName, busy?, level?, text, buttons: [{ label, run, primary?, iconName? }], onClose? }) → { update(patch), setLevel(0..1), close(), open }
import { icon } from './icons.js';

let current = null;

export function showPill(options) {
  current?.close();
  const node = document.createElement('div');
  node.className = 'pill';
  node.setAttribute('role', 'status');
  node.innerHTML = '<span class="pill-icon" aria-hidden="true"></span><span class="pill-level" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>'
    + '<span class="pill-text"></span><span class="pill-buttons"></span>';
  const $ = (s) => node.querySelector(s);
  const bars = [...node.querySelectorAll('.pill-level i')];
  let o = {};
  const pill = {
    open: true,
    update(patch) {
      const buttons = patch.buttons && patch.buttons !== o.buttons;
      o = { ...o, ...patch };
      node.classList.toggle('pill-busy', !!o.busy);
      $('.pill-level').hidden = !o.level;
      const ic = o.busy ? '' : icon(o.iconName, 16);
      if ($('.pill-icon').dataset.name !== `${o.iconName}${!!o.busy}`) { $('.pill-icon').innerHTML = ic; $('.pill-icon').dataset.name = `${o.iconName}${!!o.busy}`; }
      $('.pill-text').textContent = o.text || '';
      if (!buttons) return;
      $('.pill-buttons').replaceChildren(...o.buttons.map((b) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `pill-btn${b.primary ? ' primary' : ''}`;
        if (b.iconName) { btn.innerHTML = icon(b.iconName, 16); btn.classList.add('pill-btn-icon'); btn.title = b.label; btn.setAttribute('aria-label', b.label); } else btn.textContent = b.label;
        btn.addEventListener('mousedown', (e) => e.preventDefault()); // the caret stays in the document
        btn.addEventListener('click', () => b.run());
        return btn;
      }));
    },
    setLevel(v) {
      bars.forEach((bar, i) => { bar.style.transform = `scaleY(${Math.max(0.15, Math.min(1, v * [0.55, 0.85, 1, 0.8, 0.5][i])).toFixed(2)})`; });
    },
    close() {
      if (!pill.open) return;
      pill.open = false;
      if (current === pill) current = null;
      node.remove();
      o.onClose?.();
    },
  };
  pill.update({ buttons: [], ...options });
  (document.getElementById('overlay-root') || document.body).appendChild(node);
  current = pill;
  return pill;
}
