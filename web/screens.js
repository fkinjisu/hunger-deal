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
  let chat = null;       // the open chat, if any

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
    if (name !== 'chat') leaveChat();
    tab = name;
    ['request', 'sell', 'deals', 'chat'].forEach((t) => { $('tab-' + t).hidden = t !== name; });
    const highlighted = name === 'chat' ? 'deals' : name;
    document.querySelectorAll('.tabbar button').forEach((button) => {
      if (button.dataset.tab === highlighted) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    });
    say('');
    refresh();
  }

  function refresh() {
    if (!started) return;
    if (tab === 'request') loadMyRequests();
    else if (tab === 'sell') loadSell();
    else if (tab === 'chat') loadMessages();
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
    say('You accepted this request. Open the chat in Deals to talk to the buyer.', 'ok');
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

    const otherEmail = emails[otherId] || 'another student';
    const actions = [
      el('button', {
        type: 'button', class: live ? 'btn primary' : 'btn', text: live ? 'Open chat' : 'View chat',
        onclick: () => openChat(m, otherEmail, isBuyer),
      }),
    ];
    if (live) {
      actions.push(el('button', {
        type: 'button', class: 'btn',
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
      el('p', { text: 'With ' + otherEmail }),
      r.note ? el('p', { text: r.note }) : null,
      el('div', { class: 'actions' }, ...actions),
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

  // ---------- chat ----------
  const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

  function openChat(m, otherEmail, isBuyer) {
    leaveChat();
    const live = m.status === 'active' || m.status === 'pending_confirmation';
    chat = { matchId: m.id, live, urls: {}, key: '', channel: null, timer: null };

    $('chat-title').textContent = otherEmail;
    $('chat-sub').textContent = `${isBuyer ? 'Buying' : 'Selling'} · ${MEAL_LABEL[m.requests.meal]} · ₹${m.requests.initial_price}`;
    $('chat-hint').textContent = !live
      ? 'This deal is closed. You can read the chat but not send messages.'
      : isBuyer
        ? 'The seller will send the meal QR here. Tap the image to show it full screen at the mess.'
        : 'Send the meal QR here as an image. It is unique to the meal and the day.';
    $('chat-form').hidden = !live;
    $('chat-list').replaceChildren();

    showTab('chat');   // also loads the messages

    chat.channel = sb.channel('chat-' + m.id)
      .on('postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'messages', filter: 'match_id=eq.' + m.id },
        () => loadMessages())
      .subscribe();
    chat.timer = setInterval(loadMessages, 8000);   // safety net if live updates drop
  }

  function leaveChat() {
    if (!chat) return;
    clearInterval(chat.timer);
    if (chat.channel && sb) sb.removeChannel(chat.channel);
    chat = null;
  }

  async function loadMessages() {
    if (!chat) return;
    const matchId = chat.matchId;
    const { data, error } = await sb.from('messages')
      .select('id, sender_id, type, body, image_path, created_at')
      .eq('match_id', matchId)
      .order('created_at', { ascending: true });
    if (!chat || chat.matchId !== matchId) return;   // user left meanwhile
    if (error) { fail(error); return; }
    await attachImageUrls(data);
    if (!chat || chat.matchId !== matchId) return;
    renderMessages(data);
  }

  // Images live in a private bucket; each one needs a short-lived signed link.
  async function attachImageUrls(messages) {
    const now = Date.now();
    const need = messages
      .filter((m) => m.type === 'image' && m.image_path)
      .map((m) => m.image_path)
      .filter((path) => !chat.urls[path] || now - chat.urls[path].at > 45 * 60 * 1000);
    if (!need.length) return;
    const { data, error } = await sb.storage.from('chat-images').createSignedUrls(need, 3600);
    if (error) { console.error('[hunger-deal]', error); return; }
    (data || []).forEach((row) => {
      if (row.signedUrl) chat.urls[row.path] = { url: row.signedUrl, at: now };
    });
  }

  function renderMessages(messages) {
    const key = messages.map((m) => m.id + (m.type === 'image'
      ? ':' + (chat.urls[m.image_path] ? chat.urls[m.image_path].at : 'x') : '')).join(',');
    if (key === chat.key) return;          // nothing changed
    const firstRender = chat.key === '';
    chat.key = key;

    const list = $('chat-list');
    const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 80;

    if (!messages.length) {
      list.replaceChildren(el('p', { class: 'chat-empty', text: 'No messages yet. Say hello.' }));
      return;
    }

    list.replaceChildren(...messages.map((m) => {
      const mine = m.sender_id === uid;
      const time = new Date(m.created_at).toLocaleTimeString('en-IN',
        { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' });
      let content;
      if (m.type === 'image') {
        const link = chat.urls[m.image_path];
        content = link
          ? el('img', { src: link.url, alt: 'Shared image', loading: 'lazy',
              onclick: () => openLightbox(link.url) })
          : el('p', { text: 'Image not available (it may have been deleted).' });
      } else {
        content = el('p', { text: m.body });
      }
      return el('div', { class: 'bubble ' + (mine ? 'me' : 'them') }, content, el('time', { text: time }));
    }));

    if (firstRender || nearBottom) list.scrollTop = list.scrollHeight;
  }

  function chatFail(error) {
    console.error('[hunger-deal]', error);
    const text = (error && error.message ? error.message : '').toLowerCase();
    if (text.includes('row-level security') || text.includes('violates')) {
      say('This chat is closed, so new messages cannot be sent.', 'error');
    } else {
      say((error && error.message) || 'Could not send. Try again.', 'error');
    }
  }

  async function sendText(event) {
    event.preventDefault();
    if (!chat || !chat.live) return;
    const input = $('chat-input');
    const body = input.value.trim();
    if (!body) return;
    input.disabled = true;
    const { error } = await sb.from('messages')
      .insert({ match_id: chat.matchId, sender_id: uid, type: 'text', body });
    input.disabled = false;
    if (error) { chatFail(error); return; }
    input.value = '';
    input.focus();
    loadMessages();
  }

  // Re-draws the picture as a JPEG. This shrinks it and also drops hidden
  // data such as the phone's location that photos can carry.
  function compressImage(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        const scale = Math.min(1, 1600 / Math.max(img.width, img.height));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Could not process that image.'))),
          'image/jpeg', 0.9);
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('That file is not a readable image.')); };
      img.src = url;
    });
  }

  async function sendImage(file) {
    if (!chat || !chat.live || !file) return;
    if (!IMAGE_TYPES.includes(file.type)) {
      say('Only JPEG, PNG or WebP images can be sent.', 'error');
      return;
    }
    if (file.size > 25 * 1024 * 1024) {
      say('That image is too large. Choose a smaller one.', 'error');
      return;
    }
    const matchId = chat.matchId;
    say('Sending image...');
    try {
      const blob = await compressImage(file);
      if (blob.size > 4.5 * 1024 * 1024) throw new Error('That image is still too large. Choose a smaller one.');
      const name = (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : Date.now() + '-' + Math.random().toString(16).slice(2);
      const path = `${matchId}/${name}.jpg`;
      const up = await sb.storage.from('chat-images').upload(path, blob, { contentType: 'image/jpeg', upsert: false });
      if (up.error) throw up.error;
      const ins = await sb.from('messages').insert({ match_id: matchId, sender_id: uid, type: 'image', image_path: path });
      if (ins.error) throw ins.error;
      say('Image sent.', 'ok');
      loadMessages();
    } catch (error) {
      chatFail(error);
    }
  }

  function openLightbox(url) {
    $('lightbox-img').src = url;
    $('lightbox').hidden = false;
  }

  function closeLightbox() {
    $('lightbox').hidden = true;
    $('lightbox-img').removeAttribute('src');
  }

  // ---------- start / stop ----------
  function bindOnce() {
    if (bound) return;
    bound = true;
    document.querySelectorAll('.tabbar button').forEach((button) => {
      button.addEventListener('click', () => showTab(button.dataset.tab));
    });
    $('req-form').addEventListener('submit', submitRequest);
    $('chat-form').addEventListener('submit', sendText);
    $('chat-back').addEventListener('click', () => showTab('deals'));
    $('chat-attach').addEventListener('click', () => $('chat-file').click());
    $('chat-file').addEventListener('change', (event) => {
      const file = event.target.files && event.target.files[0];
      event.target.value = '';          // lets the same photo be chosen again
      sendImage(file);
    });
    $('lightbox').addEventListener('click', closeLightbox);
    document.addEventListener('keydown', (event) => { if (event.key === 'Escape') closeLightbox(); });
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
    leaveChat();
    started = false;
    uid = null;
    clearInterval(tickTimer);
    clearTimeout(debounceTimer);
    if (channel && sb) sb.removeChannel(channel);
    channel = null;
    ['req-list', 'open-list', 'deal-list', 'sell-prefs', 'chat-list'].forEach((id) => $(id).replaceChildren());
    say('');
  }

  window.Screens = { start, stop };
})();
