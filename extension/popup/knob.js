// Rotary knob control for the popup. Drag up/down or scroll to change.
// Exposes globalThis.PPKnob.create(options) -> element.
(function (root) {
  'use strict';
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const ANGLE_MIN = -135;
  const ANGLE_MAX = 135;

  function create(opts) {
    const { label, min, max, step, fmt, onChange } = opts;
    let value = opts.value;

    const wrap = document.createElement('div');
    wrap.className = 'knob';
    wrap.tabIndex = 0;

    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 60 60');
    svg.setAttribute('width', '52');
    svg.setAttribute('height', '52');

    const body = document.createElementNS(SVG_NS, 'circle');
    body.setAttribute('cx', '30');
    body.setAttribute('cy', '30');
    body.setAttribute('r', '24');
    body.setAttribute('class', 'knob-body');

    const ticks = document.createElementNS(SVG_NS, 'path');
    ticks.setAttribute('class', 'knob-ticks');
    // Arc track drawn once, from min to max.
    ticks.setAttribute('d', arcPath(30, 30, 27, ANGLE_MIN, ANGLE_MAX));

    const fill = document.createElementNS(SVG_NS, 'path');
    fill.setAttribute('class', 'knob-fill');

    const pointer = document.createElementNS(SVG_NS, 'line');
    pointer.setAttribute('x1', '30');
    pointer.setAttribute('y1', '30');
    pointer.setAttribute('x2', '30');
    pointer.setAttribute('y2', '10');
    pointer.setAttribute('class', 'knob-pointer');

    svg.append(ticks, fill, body, pointer);

    const name = document.createElement('div');
    name.className = 'knob-label';
    name.textContent = label;
    const readout = document.createElement('div');
    readout.className = 'knob-value';

    wrap.append(svg, name, readout);

    const snap = (v) => {
      const s = Math.round(v / step) * step;
      return Math.min(max, Math.max(min, Number(s.toFixed(4))));
    };

    function render() {
      const t = (value - min) / (max - min);
      const angle = ANGLE_MIN + (ANGLE_MAX - ANGLE_MIN) * t;
      pointer.setAttribute('transform', `rotate(${angle - 0} 30 30)`);
      fill.setAttribute('d', t > 0.001 ? arcPath(30, 30, 27, ANGLE_MIN, angle) : '');
      readout.textContent = fmt(value);
    }

    function set(v, emit) {
      value = snap(v);
      render();
      if (emit) onChange(value);
    }

    let dragY = null;
    let dragStart = 0;
    wrap.addEventListener('pointerdown', (e) => {
      dragY = e.clientY;
      dragStart = value;
      wrap.setPointerCapture(e.pointerId);
      wrap.classList.add('active');
    });
    wrap.addEventListener('pointermove', (e) => {
      if (dragY === null) return;
      const range = max - min;
      // 200 px of vertical drag covers the full range. Shift gives fine control.
      const scale = e.shiftKey ? 0.1 : 1;
      set(dragStart + ((dragY - e.clientY) / 200) * range * scale, true);
    });
    const endDrag = () => {
      dragY = null;
      wrap.classList.remove('active');
    };
    wrap.addEventListener('pointerup', endDrag);
    wrap.addEventListener('pointercancel', endDrag);
    wrap.addEventListener('wheel', (e) => {
      e.preventDefault();
      set(value + (e.deltaY < 0 ? step : -step), true);
    }, { passive: false });
    wrap.addEventListener('dblclick', () => set(opts.value, true));

    render();
    return {
      el: wrap,
      set: (v) => set(v, false)
    };
  }

  // SVG arc from angle a0 to a1 (degrees, 0 = up, clockwise positive).
  function arcPath(cx, cy, r, a0, a1) {
    const pt = (a) => {
      const rad = ((a - 90) * Math.PI) / 180;
      return [cx + r * Math.cos(rad), cy + r * Math.sin(rad)];
    };
    const [x0, y0] = pt(a0);
    const [x1, y1] = pt(a1);
    const large = a1 - a0 > 180 ? 1 : 0;
    return `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${r} ${r} 0 ${large} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
  }

  root.PPKnob = { create };
})(typeof globalThis !== 'undefined' ? globalThis : window);
