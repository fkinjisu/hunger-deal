// hunger-deal | js/request.js
// BUYER: ask for a meal token, see and cancel my requests for today.

(function () {
  'use strict';
  const { MEALS, MEAL_LABEL, REQUEST_STATUS, $, el, istDate, fmtCutoff, mealClosed,
          timeAgo, say, fail, badge } = HD.core;
  const S = HD.core.state;

  let optionsKey = '';

  // Greys out meals whose cutoff has passed. Rebuilt only when something
  // changed, so an open dropdown is not interrupted by live updates.
  function updateOptions() {
    const key = MEALS.map((m) => (mealClosed(m) ? '1' : '0') + (S.cutoffs[m] || '')).join(',');
    if (key === optionsKey) return;
    optionsKey = key;

    const select = $('req-meal');
    const previous = select.value;
    select.replaceChildren(...MEALS.map((meal) => {
      const closed = mealClosed(meal);
      const note = closed ? 'closed for today' : 'closes ' + fmtCutoff(S.cutoffs[meal]);
      return el('option', { value: meal, disabled: closed, text: `${MEAL_LABEL[meal]} (${note})` });
    }));
    const firstOpen = MEALS.find((meal) => !mealClosed(meal));
    select.value = previous && !mealClosed(previous) ? previous : (firstOpen || '');
    $('req-submit').disabled = !firstOpen;
  }

  async function submit(event) {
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
    const { error } = await S.sb.rpc('create_request', { p_meal: meal, p_price: price, p_note: note || null });
    button.disabled = false;

    if (error) { fail(error); return; }
    $('req-note').value = '';
    say('Request sent. Sellers have been notified in the app.', 'ok');
    loadMine();
  }

  async function loadMine() {
    const { data, error } = await S.sb.from('requests')
      .select('id, meal, initial_price, note, status, created_at')
      .eq('buyer_id', S.uid)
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
              onclick: (e) => cancel(e.currentTarget, r.id) }))
        : null,
    )));
  }

  async function cancel(button, id) {
    if (!window.confirm('Cancel this request?')) return;
    button.disabled = true;
    const { error } = await S.sb.rpc('cancel_request', { p_request_id: id });
    if (error) { fail(error); button.disabled = false; return; }
    say('Request cancelled.', 'ok');
    loadMine();
  }

  HD.request = {
    init() { $('req-form').addEventListener('submit', submit); },
    load() { updateOptions(); loadMine(); },
    updateOptions,
    reset() { optionsKey = ''; $('req-list').replaceChildren(); },
  };
})();
