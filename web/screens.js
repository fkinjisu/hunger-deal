// hunger-deal | screens.js
// Milestones 4-6: seller settings, buyer requests, open-request list with
// Accept, and a Deals tab (cancel / find another seller / mark completed).
// Every rule is enforced in the database; this file only shows things and
// calls the database functions.

(function () {
  'use strict';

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

  const $ = (id) => document.getElementById(id);

  let sb = null;
  let uid = null;
  let started = false;
  let bound = false;
  let tab = 'request';
  let cutoffs = {};      // meal -> 'HH:MM:SS' (IST)
  let prefs = {};        // meal -> boolean (saved preference)
  let daily = {};        // meal -> boolean (today's switch; missing = on)
  let channel = null;
  let tickTimer = null;
  let debounceTimer = null;

  // ---------- small helpers ----------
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
    return Boolean(cutoffs[meal]) && istTime() >= cutoffs[meal];
  }

  function timeAgo(iso) {
    const mins = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
    if (mins < 1) return 'just now';
    if (mins < 60) return `${mins} min ago`;
    return `${Math.floor(mins / 60)} h ago`;
  }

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

  // ---------- tabs ----------
  function showTab(name) {
    tab = name;
    ['request', 'sell', 'deals'].forEach((t) => { $('tab-' + t).hidden = t !== name; });
    document.querySelectorAll('.tabbar button').forEach((button) => {
      if (button.dataset.tab === name) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    });
    say('');
    refresh();
  }

  function refresh() {
    if (!started) return;
    if (tab === 'request') loadMyRequests();
    else if (tab === 'sell') loadSell();
    else loadDeals();
  }

  function scheduleRefresh() {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(refresh, 500);
  }

  // ---------- cutoffs and the request form ----------
  async function loadCutoffs() {
    const { data, error } = await sb.from('meal_windows').select('meal, cutoff_time');
    if (error) { fail(error); return; }
    cutoffs = {};
    data.forEach((row) => { cutoffs[row.meal] = row.cutoff_time; });
  }

  function updateMealOptions() {
    const select = $('req-meal');
    const previous = select.value;
    select.replaceChildren(...MEALS.map((meal) => {
      const closed = mealClosed(meal);
      const note = closed ? 'closed for today' : 'closes ' + fmtCutoff(cutoffs[meal]);
      return el('option', { value: meal, disabled: closed, text: `${MEAL_LABEL[meal]} (${note})` });
    }));
    const firstOpen = MEALS.find((meal) => !mealClosed(meal));
    select.value = previous && !mealClosed(previous) ? previous : (firstOpen || '');
    $('req-submit').disabled = !firstOpen;
  }

  async function submitRequest(event) {
    event.preventDefault();
    const meal = $('req-meal').value;
    const price = parseInt($('req-price').value, 10);
    const note = $('req-note').value.trim();

    if (!meal) { say('No meals are open for requests right now.', 'error'); return; }
    if (!Number.isInteger(price) || price < 0 || price > 2000) {
      say('Enter a price between 0 and 2000.', 'error');
      return;
    }

    const button = $('req-submit');
    button.disabled = true;
    const { error } = await sb.rpc('create_request', { p_meal: meal, p_price: price, p_note: note || null });
    button.disabled = false;

    if (error) { fail(error); return; }
    $('req-note').value = '';
    say('Request sent. Sellers have been notified in the app.', 'ok');
    loadMyRequests();
  }

  async function loadMyRequests() {
    const { data, error } = await sb.from('requests')
      .select('id, meal, initial_price, note, status, created_at')
      .eq('buyer_id', uid)
      .eq('request_date', istDate())
      .order('created_at', { ascending: false });
    if (error) { fail(error); return; }

    const list = $('req-list');
    if (!data.length) {
      list.replaceChildren(el('p', { class: 'empty', text: 'No requests yet today.' }));
      return;
    }
    list.replaceChildren(...data.map((r) => el('div', { class: 'card' },
      el('h4', {}, `${MEAL_LABEL[r.meal]} · ₹${r.initial_price}`, badge(r.status, REQUEST_STATUS[r.status] || r.status)),
      r.note ? el('p', { text: r.note }) : null,
      el('p', { text: 'Requested ' + timeAgo(r.created_at) }),
      r.status === 'open'
        ? el('div', { class: 'actions' },
            el('button', { type: 'button', class: 'btn danger', text: 'Cancel request',
              onclick: (e) => cancelRequest(e.currentTarget, r.id) }))
        : null,
    )));
  }

  async function cancelRequest(button, id) {
    if (!window.confirm('Cancel this request?')) return;
    button.disabled = true;
    const { error } = await sb.rpc('cancel_request', { p_request_id: id });
    if (error) { fail(error); button.disabled = false; return; }
    say('Request cancelled.', 'ok');
    loadMyRequests();
  }

  // ---------- seller: settings and open requests ----------
  async function loadSell() {
    const today = istDate();
    const [p, d, o] = await Promise.all([
      sb.from('seller_preferences').select('meal, enabled_default').eq('user_id', uid),
      sb.from('seller_daily_availability').select('meal, enabled').eq('user_id', uid).eq('date', today),
      sb.from('requests')
        .select('id, meal, initial_price, note, created_at')
        .eq('status', 'open').eq('request_date', today).neq('buyer_id', uid)
        .order('created_at', { ascending: true }),
    ]);
    const firstError = p.error || d.error || o.error;
    if (firstError) { fail(firstError); return; }

    prefs = {};
    p.data.forEach((row) => { prefs[row.meal] = row.enabled_default; });
    daily = {};
    d.data.forEach((row) => { daily[row.meal] = row.enabled; });

    renderPrefs();
    renderOpen(o.data);
  }

  function renderPrefs() {
    const cells = [
      el('div', { class: 'head', text: 'Meal' }),
      el('div', { class: 'head', text: 'I sell this' }),
      el('div', { class: 'head', text: 'On today' }),
    ];
    MEALS.forEach((meal) => {
      const saved = prefs[meal] === true;
      const today = daily[meal] !== false;
      cells.push(
        el('div', { class: 'name', text: MEAL_LABEL[meal] }),
        el('div', { class: 'cell' }, el('input', {
          type: 'checkbox', 'aria-label': `Sell ${MEAL_LABEL[meal]}`, checked: saved,
          onchange: (e) => savePref(meal, e.currentTarget.checked),
        })),
        el('div', { class: 'cell' }, el('input', {
          type: 'checkbox', 'aria-label': `${MEAL_LABEL[meal]} on today`,
          checked: saved && today, disabled: !saved,
          onchange: (e) => saveDaily(meal, e.currentTarget.checked),
        })),
      );
    });
    $('sell-prefs').replaceChildren(el('div', { class: 'meal-grid' }, ...cells));
  }

  async function savePref(meal, on) {
    const { error } = await sb.from('seller_preferences')
      .upsert({ user_id: uid, meal, enabled_default: on }, { onConflict: 'user_id,meal' });
    if (error) { fail(error); renderPrefs(); return; }
    prefs[meal] = on;
    renderPrefs();
    say(on ? `You'll see ${MEAL_LABEL[meal]} requests.` : `${MEAL_LABEL[meal]} requests are hidden.`, 'ok');
    loadSell();
  }

  async function saveDaily(meal, on) {
    const { error } = await sb.from('seller_daily_availability')
      .upsert({ user_id: uid, meal, date: istDate(), enabled: on }, { onConflict: 'user_id,meal,date' });
    if (error) { fail(error); renderPrefs(); return; }
    daily[meal] = on;
    renderPrefs();
    say(on ? `${MEAL_LABEL[meal]} is on for today.` : `${MEAL_LABEL[meal]} is off for today.`, 'ok');
    loadSell();
  }

  function renderOpen(rows) {
    const list = $('open-list');
    const anyOn = MEALS.some((meal) => prefs[meal] === true && daily[meal] !== false);
    const visible = rows.filter((r) => !mealClosed(r.meal));

    if (!anyOn) {
      list.replaceChildren(el('p', { class: 'empty', text: 'Turn on at least one meal above to see requests.' }));
      return;
    }
    if (!visible.length) {
      list.replaceChildren(el('p', { class: 'empty', text: 'No open requests right now. New ones appear here automatically.' }));
      return;
    }
    list.replaceChildren(...visible.map((r) => el('div', { class: 'card' },
      el('h4', {}, `${MEAL_LABEL[r.meal]} · ₹${r.initial_price}`),
      r.note ? el('p', { text: r.note }) : null,
      el('p', { text: `Requested ${timeAgo(r.created_at)} · closes ${fmtCutoff(cutoffs[r.meal])}` }),
      el('div', { class: 'actions' },
        el('button', { type: 'button', class: 'btn primary', text: 'Accept',
          onclick: (e) => acceptRequest(e.currentTarget, r.id) })),
    )));
  }

  async function acceptRequest(button, id) {
    button.disabled = true;
    const { error } = await sb.rpc('accept_request', { p_request_id: id });
    if (error) {
      fail(error);
      loadSell();   // the list may be out of date (someone else was faster)
      return;
    }
    say('You accepted this request. Chat arrives in the next update; for now the buyer\'s email is in Deals.', 'ok');
    showTab('deals');
  }

  // ---------- deals ----------
  async function loadDeals() {
    const { data, error } = await sb.from('matches')
      .select('id, status, seller_id, created_at, requests(id, buyer_id, meal, initial_price, note, request_date)')
      .order('created_at', { ascending: false })
      .limit(30);
    if (error) { fail(error); return; }

    const deals = data.filter((m) => m.requests && (m.seller_id === uid || m.requests.buyer_id === uid));
    const list = $('deal-list');
    if (!deals.length) {
      list.replaceChildren(el('p', { class: 'empty', text: 'No deals yet. Accept a request in Sell, or make one in Request.' }));
      return;
    }

    const otherIds = [...new Set(deals.map((m) => (m.seller_id === uid ? m.requests.buyer_id : m.seller_id)))];
    const matchIds = deals.map((m) => m.id);
    const [people, confirms] = await Promise.all([
      sb.from('profiles').select('id, email, name').in('id', otherIds),
      sb.from('completion_confirmations').select('match_id, user_id').in('match_id', matchIds),
    ]);
    const emails = {};
    (people.data || []).forEach((row) => { emails[row.id] = row.email; });
    const confirmed = new Set((confirms.data || []).map((row) => row.match_id + ':' + row.user_id));

    list.replaceChildren(...deals.map((m) => dealCard(m, emails, confirmed)));
  }

  function dealCard(m, emails, confirmed) {
    const r = m.requests;
    const isBuyer = r.buyer_id === uid;
    const otherId = isBuyer ? m.seller_id : r.buyer_id;
    const live = m.status === 'active' || m.status === 'pending_confirmation';
    const iConfirmed = confirmed.has(m.id + ':' + uid);

    const actions = [];
    if (live) {
      actions.push(el('button', {
        type: 'button', class: 'btn primary',
        text: iConfirmed ? 'Waiting for the other person' : 'Mark as completed',
        disabled: iConfirmed,
        onclick: (e) => completeDeal(e.currentTarget, m.id),
      }));
      if (isBuyer) {
        actions.push(el('button', {
          type: 'button', class: 'btn', text: 'Find another seller',
          onclick: (e) => runDealAction(e.currentTarget, 'release_match', { p_match_id: m.id },
            'Look for a different seller? This deal will be closed.', 'Looking for another seller.'),
        }));
      }
      actions.push(el('button', {
        type: 'button', class: 'btn danger', text: 'Cancel deal',
        onclick: (e) => runDealAction(e.currentTarget, 'cancel_match', { p_match_id: m.id },
          'Cancel this deal?', 'Deal cancelled.'),
      }));
    }

    return el('div', { class: 'card' },
      el('h4', {}, `${isBuyer ? 'Buying' : 'Selling'} · ${MEAL_LABEL[r.meal]} · ₹${r.initial_price}`,
        badge(m.status, DEAL_STATUS[m.status] || m.status)),
      el('p', { text: 'With ' + (emails[otherId] || 'another student') }),
      r.note ? el('p', { text: r.note }) : null,
      live ? el('p', { text: 'Chat is coming in the next update. Agree the price and hand over the token with the person above.' }) : null,
      actions.length ? el('div', { class: 'actions' }, ...actions) : null,
    );
  }

  async function completeDeal(button, matchId) {
    button.disabled = true;
    const { data, error } = await sb.rpc('confirm_completion', { p_match_id: matchId });
    if (error) { fail(error); button.disabled = false; return; }
    say(data === 'completed' ? 'Deal completed. Thanks!' : 'Marked. Waiting for the other person to confirm.', 'ok');
    loadDeals();
  }

  async function runDealAction(button, fn, args, confirmText, doneText) {
    if (!window.confirm(confirmText)) return;
    button.disabled = true;
    const { error } = await sb.rpc(fn, args);
    if (error) { fail(error); button.disabled = false; return; }
    say(doneText, 'ok');
    loadDeals();
  }

  // ---------- start / stop ----------
  function bindOnce() {
    if (bound) return;
    bound = true;
    document.querySelectorAll('.tabbar button').forEach((button) => {
      button.addEventListener('click', () => showTab(button.dataset.tab));
    });
    $('req-form').addEventListener('submit', submitRequest);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
  }

  async function start(client, user) {
    if (started && uid === user.id) return;   // sign-in events can repeat
    stop();
    sb = client;
    uid = user.id;
    started = true;
    $('app-who').textContent = user.email || '';
    bindOnce();

    await loadCutoffs();
    updateMealOptions();
    showTab('request');

    channel = sb.channel('hunger-deal-live')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'requests' }, scheduleRefresh)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'matches' }, scheduleRefresh)
      .subscribe();

    // Safety net if live updates drop: refresh and re-check cutoffs every 30 s.
    tickTimer = setInterval(() => { updateMealOptions(); refresh(); }, 30000);
  }

  function stop() {
    started = false;
    uid = null;
    clearInterval(tickTimer);
    clearTimeout(debounceTimer);
    if (channel && sb) sb.removeChannel(channel);
    channel = null;
    ['req-list', 'open-list', 'deal-list', 'sell-prefs'].forEach((id) => $(id).replaceChildren());
    say('');
  }

  window.Screens = { start, stop };
})();
