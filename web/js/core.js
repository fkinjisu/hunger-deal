// hunger-deal | js/core.js
// Shared helpers and state used by every feature file. Loaded first.

(function () {
  'use strict';
  window.HD = window.HD || {};

  const MEALS = ['breakfast', 'lunch', 'snacks', 'dinner'];
  const MEAL_LABEL = { breakfast: 'Breakfast', lunch: 'Lunch', snacks: 'Snacks', dinner: 'Dinner' };
  const REQUEST_STATUS = {
    open: 'Waiting for a seller',
    matched: 'Matched (see Deals)',
    expired: 'Expired',
    cancelled: 'Cancelled',
    completed: 'Completed',
  };
  const DEAL_STATUS = {
    active: 'In progress',
    pending_confirmation: 'Waiting for confirmation',
    completed: 'Completed',
    cancelled: 'Cancelled',
    released: 'Released',
  };

  // Filled in by main.js when someone signs in.
  const state = { sb: null, uid: null, cutoffs: {} };   // cutoffs: meal -> 'HH:MM:SS' (IST)

  const $ = (id) => document.getElementById(id);

  // Builds an element without innerHTML, so user text can never be run as code.
  function el(tag, props = {}, ...kids) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (key === 'class') node.className = value;
      else if (key === 'text') node.textContent = value;
      else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
      else if (value !== false && value != null) node.setAttribute(key, value === true ? '' : value);
    }
    kids.flat().forEach((kid) => { if (kid != null) node.append(kid); });
    return node;
  }

  function istDate() {
    return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }); // YYYY-MM-DD
  }

  function istTime() {
    return new Date().toLocaleTimeString('en-GB', {
      timeZone: 'Asia/Kolkata', hour12: false, hourCycle: 'h23',
    }); // HH:MM:SS
  }

  function fmtCutoff(t) {
    if (!t) return '';
    const [h, m] = t.split(':').map(Number);
    const suffix = h >= 12 ? 'PM' : 'AM';
    const h12 = h % 12 === 0 ? 12 : h % 12;
    return `${h12}:${String(m).padStart(2, '0')} ${suffix}`;
  }

  function mealClosed(meal) {
    return Boolean(state.cutoffs[meal]) && istTime() >= state.cutoffs[meal];
  }

  function timeAgo(iso) {
    const mins = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
    if (mins < 1) return 'just now';
    if (mins < 60) return `${mins} min ago`;
    return `${Math.floor(mins / 60)} h ago`;
  }

  // The status line at the top of the app.
  function say(text, kind) {
    const node = $('app-msg');
    node.textContent = text || '';
    node.className = 'msg' + (kind ? ' ' + kind : '');
  }

  function fail(error, fallback) {
    console.error('[hunger-deal]', error);
    say((error && error.message) || fallback || 'Something went wrong. Try again.', 'error');
  }

  function badge(status, label) {
    return el('span', { class: 'badge ' + status, text: label });
  }

  async function loadCutoffs() {
    const { data, error } = await state.sb.from('meal_windows').select('meal, cutoff_time');
    if (error) { fail(error); return; }
    state.cutoffs = {};
    data.forEach((row) => { state.cutoffs[row.meal] = row.cutoff_time; });
  }

  HD.core = {
    MEALS, MEAL_LABEL, REQUEST_STATUS, DEAL_STATUS, state,
    $, el, istDate, istTime, fmtCutoff, mealClosed, timeAgo, say, fail, badge, loadCutoffs,
  };
})();
