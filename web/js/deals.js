// hunger-deal | js/deals.js
// BOTH SIDES: my deals, with chat, mark as completed, find another seller, cancel.

(function () {
  'use strict';
  const { MEAL_LABEL, DEAL_STATUS, $, el, say, fail, badge } = HD.core;
  const S = HD.core.state;

  async function load() {
    const { data, error } = await S.sb.from('matches')
      .select('id, status, seller_id, created_at, requests(id, buyer_id, meal, initial_price, note, request_date)')
      .order('created_at', { ascending: false })
      .limit(30);
    if (error) { fail(error); return; }

    const deals = data.filter((m) => m.requests && (m.seller_id === S.uid || m.requests.buyer_id === S.uid));
    const list = $('deal-list');
    if (!deals.length) {
      list.replaceChildren(el('p', { class: 'empty', text: 'No deals yet. Accept a request in Sell, or make one in Request.' }));
      return;
    }

    const otherIds = [...new Set(deals.map((m) => (m.seller_id === S.uid ? m.requests.buyer_id : m.seller_id)))];
    const matchIds = deals.map((m) => m.id);
    const [people, confirms] = await Promise.all([
      S.sb.from('profiles').select('id, email, name').in('id', otherIds),
      S.sb.from('completion_confirmations').select('match_id, user_id').in('match_id', matchIds),
    ]);
    const emails = {};
    (people.data || []).forEach((row) => { emails[row.id] = row.email; });
    const confirmed = new Set((confirms.data || []).map((row) => row.match_id + ':' + row.user_id));

    list.replaceChildren(...deals.map((m) => card(m, emails, confirmed)));
  }

  function card(m, emails, confirmed) {
    const r = m.requests;
    const isBuyer = r.buyer_id === S.uid;
    const otherId = isBuyer ? m.seller_id : r.buyer_id;
    const otherEmail = emails[otherId] || 'another student';
    const live = m.status === 'active' || m.status === 'pending_confirmation';
    const iConfirmed = confirmed.has(m.id + ':' + S.uid);

    const actions = [
      el('button', {
        type: 'button', class: live ? 'btn primary' : 'btn', text: live ? 'Open chat' : 'View chat',
        onclick: () => HD.chat.open(m, otherEmail, isBuyer),
      }),
    ];
    if (live) {
      actions.push(el('button', {
        type: 'button', class: 'btn',
        text: iConfirmed ? 'Waiting for the other person' : 'Mark as completed',
        disabled: iConfirmed,
        onclick: (e) => complete(e.currentTarget, m.id),
      }));
      if (isBuyer) {
        actions.push(el('button', {
          type: 'button', class: 'btn', text: 'Find another seller',
          onclick: (e) => run(e.currentTarget, 'release_match', { p_match_id: m.id },
            'Look for a different seller? This deal will be closed.', 'Looking for another seller.'),
        }));
      }
      actions.push(el('button', {
        type: 'button', class: 'btn danger', text: 'Cancel deal',
        onclick: (e) => run(e.currentTarget, 'cancel_match', { p_match_id: m.id },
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

  async function complete(button, matchId) {
    button.disabled = true;
    const { data, error } = await S.sb.rpc('confirm_completion', { p_match_id: matchId });
    if (error) { fail(error); button.disabled = false; return; }
    say(data === 'completed' ? 'Deal completed. Thanks!' : 'Marked. Waiting for the other person to confirm.', 'ok');
    load();
  }

  async function run(button, fn, args, confirmText, doneText) {
    if (!window.confirm(confirmText)) return;
    button.disabled = true;
    const { error } = await S.sb.rpc(fn, args);
    if (error) { fail(error); button.disabled = false; return; }
    say(doneText, 'ok');
    load();
  }

  HD.deals = {
    init() {},
    load,
    reset() { $('deal-list').replaceChildren(); },
  };
})();
