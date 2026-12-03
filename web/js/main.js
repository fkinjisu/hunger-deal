// hunger-deal | js/main.js
// Starts and stops the app after sign-in/sign-out, switches tabs, and keeps
// lists fresh (live updates plus a 30-second safety refresh).

(function () {
  'use strict';
  const core = HD.core;
  const S = core.state;
  const { $, say, loadCutoffs } = core;

  const modules = () => ({ request: HD.request, sell: HD.sell, deals: HD.deals, chat: HD.chat });

  let started = false;
  let bound = false;
  let tab = 'request';
  let channel = null;
  let tickTimer = null;
  let debounceTimer = null;

  function showTab(name) {
    if (name !== 'chat') HD.chat.leave();
    tab = name;
    ['request', 'sell', 'deals', 'chat'].forEach((t) => { $('tab-' + t).hidden = t !== name; });
    const highlighted = name === 'chat' ? 'deals' : name;   // chat belongs to Deals
    document.querySelectorAll('.tabbar button').forEach((button) => {
      if (button.dataset.tab === highlighted) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    });
    say('');
    refresh();
  }

  function refresh() {
    if (!started) return;
    modules()[tab].load();
  }

  function scheduleRefresh() {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(refresh, 500);
  }

  function bindOnce() {
    if (bound) return;
    bound = true;
    document.querySelectorAll('.tabbar button').forEach((button) => {
      button.addEventListener('click', () => showTab(button.dataset.tab));
    });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
    Object.values(modules()).forEach((m) => m.init());
  }

  async function start(client, user) {
    if (started && S.uid === user.id) return;   // sign-in events can repeat
    stop();
    S.sb = client;
    S.uid = user.id;
    started = true;
    $('app-who').textContent = user.email || '';
    bindOnce();

    await loadCutoffs();
    showTab('request');

    channel = S.sb.channel('hunger-deal-live')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'requests' }, scheduleRefresh)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'matches' }, scheduleRefresh)
      .subscribe();

    // Safety net if live updates drop: re-check cutoffs and refresh every 30 s.
    tickTimer = setInterval(() => { HD.request.updateOptions(); refresh(); }, 30000);
  }

  function stop() {
    HD.chat.leave();
    started = false;
    S.uid = null;
    clearInterval(tickTimer);
    clearTimeout(debounceTimer);
    if (channel && S.sb) S.sb.removeChannel(channel);
    channel = null;
    Object.values(modules()).forEach((m) => m.reset());
    say('');
  }

  HD.main = { start, stop, showTab };
})();
