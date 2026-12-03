// hunger-deal | js/chat.js
// BOTH SIDES: private chat for one deal. Text and images only.
// Images are re-drawn as small JPEGs, stored in a private bucket and shown
// through short-lived signed links.

(function () {
  'use strict';
  const { MEAL_LABEL, $, el, say, fail } = HD.core;
  const S = HD.core.state;

  const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
  let chat = null;   // the open chat, if any

  function open(m, otherEmail, isBuyer) {
    leave();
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

    HD.main.showTab('chat');   // also loads the messages

    chat.channel = S.sb.channel('chat-' + m.id)
      .on('postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'messages', filter: 'match_id=eq.' + m.id },
        () => load())
      .subscribe();
    chat.timer = setInterval(load, 8000);   // safety net if live updates drop
  }

  function leave() {
    if (!chat) return;
    clearInterval(chat.timer);
    if (chat.channel && S.sb) S.sb.removeChannel(chat.channel);
    chat = null;
  }

  async function load() {
    if (!chat) return;
    const matchId = chat.matchId;
    const { data, error } = await S.sb.from('messages')
      .select('id, sender_id, type, body, image_path, created_at')
      .eq('match_id', matchId)
      .order('created_at', { ascending: true });
    if (!chat || chat.matchId !== matchId) return;   // user left meanwhile
    if (error) { fail(error); return; }
    await attachImageUrls(data);
    if (!chat || chat.matchId !== matchId) return;
    render(data);
  }

  // Each image needs a short-lived signed link (valid 1 hour, renewed after 45 min).
  async function attachImageUrls(messages) {
    const now = Date.now();
    const need = messages
      .filter((m) => m.type === 'image' && m.image_path)
      .map((m) => m.image_path)
      .filter((path) => !chat.urls[path] || now - chat.urls[path].at > 45 * 60 * 1000);
    if (!need.length) return;
    const { data, error } = await S.sb.storage.from('chat-images').createSignedUrls(need, 3600);
    if (error) { console.error('[hunger-deal]', error); return; }
    (data || []).forEach((row) => {
      if (row.signedUrl) chat.urls[row.path] = { url: row.signedUrl, at: now };
    });
  }

  function render(messages) {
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
      const mine = m.sender_id === S.uid;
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

  function sendFailed(error) {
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
    const { error } = await S.sb.from('messages')
      .insert({ match_id: chat.matchId, sender_id: S.uid, type: 'text', body });
    input.disabled = false;
    if (error) { sendFailed(error); return; }
    input.value = '';
    input.focus();
    load();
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
      const name = (window.crypto && crypto.randomUUID)
        ? crypto.randomUUID() : Date.now() + '-' + Math.random().toString(16).slice(2);
      const path = `${matchId}/${name}.jpg`;
      const up = await S.sb.storage.from('chat-images').upload(path, blob, { contentType: 'image/jpeg', upsert: false });
      if (up.error) throw up.error;
      const ins = await S.sb.from('messages').insert({ match_id: matchId, sender_id: S.uid, type: 'image', image_path: path });
      if (ins.error) throw ins.error;
      say('Image sent.', 'ok');
      load();
    } catch (error) {
      sendFailed(error);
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

  HD.chat = {
    init() {
      $('chat-form').addEventListener('submit', sendText);
      $('chat-back').addEventListener('click', () => HD.main.showTab('deals'));
      $('chat-attach').addEventListener('click', () => $('chat-file').click());
      $('chat-file').addEventListener('change', (event) => {
        const file = event.target.files && event.target.files[0];
        event.target.value = '';          // lets the same photo be chosen again
        sendImage(file);
      });
      $('lightbox').addEventListener('click', closeLightbox);
      document.addEventListener('keydown', (event) => { if (event.key === 'Escape') closeLightbox(); });
    },
    load,
    open,
    leave,
    reset() { leave(); $('chat-list').replaceChildren(); },
  };
})();
