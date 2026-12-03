// hunger-deal | js/sell.js
// SELLER: choose which meals I sell, switch meals off for today,
// see open requests and accept one.

(function () {
  'use strict';
  const { MEALS, MEAL_LABEL, $, el, istDate, fmtCutoff, mealClosed, timeAgo, say, fail } = HD.core;
  const S = HD.core.state;

  let prefs = {};   // meal -> boolean (saved preference)
  let daily = {};   // meal -> boolean (today's switch; missing = on)

  async function load() {
    const today = istDate();
    const [p, d, o] = await Promise.all([
      S.sb.from('seller_preferences').select('meal, enabled_default').eq('user_id', S.uid),
      S.sb.from('seller_daily_availability').select('meal, enabled').eq('user_id', S.uid).eq('date', today),
      // The database only returns requests this seller may see (meal on, not blocked).
      S.sb.from('requests')
        .select('id, meal, initial_price, note, created_at')
        .eq('status', 'open').eq('request_date', today).neq('buyer_id', S.uid)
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

  // ----- settings -----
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
    const { error } = await S.sb.from('seller_preferences')
      .upsert({ user_id: S.uid, meal, enabled_default: on }, { onConflict: 'user_id,meal' });
    if (error) { fail(error); renderPrefs(); return; }
    prefs[meal] = on;
    renderPrefs();
    say(on ? `You'll see ${MEAL_LABEL[meal]} requests.` : `${MEAL_LABEL[meal]} requests are hidden.`, 'ok');
    load();
  }

  async function saveDaily(meal, on) {
    const { error } = await S.sb.from('seller_daily_availability')
      .upsert({ user_id: S.uid, meal, date: istDate(), enabled: on }, { onConflict: 'user_id,meal,date' });
    if (error) { fail(error); renderPrefs(); return; }
    daily[meal] = on;
    renderPrefs();
    say(on ? `${MEAL_LABEL[meal]} is on for today.` : `${MEAL_LABEL[meal]} is off for today.`, 'ok');
    load();
  }

  // ----- open requests -----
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
      el('p', { text: `Requested ${timeAgo(r.created_at)} · closes ${fmtCutoff(S.cutoffs[r.meal])}` }),
      el('div', { class: 'actions' },
        el('button', { type: 'button', class: 'btn primary', text: 'Accept',
          onclick: (e) => accept(e.currentTarget, r.id) })),
    )));
  }

  async function accept(button, id) {
    button.disabled = true;
    const { error } = await S.sb.rpc('accept_request', { p_request_id: id });
    if (error) {
      fail(error);
      load();   // the list may be out of date (someone else was faster)
      return;
    }
    HD.main.showTab('deals');
    say('You accepted this request. Open the chat to talk to the buyer.', 'ok');
  }

  HD.sell = {
    init() {},
    load,
    reset() {
      prefs = {};
      daily = {};
      ['sell-prefs', 'open-list'].forEach((id) => $(id).replaceChildren());
    },
  };
})();
