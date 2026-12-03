// hunger-deal | js/auth.js
// LOGIN: Bennett email one-time code, and switching between the login card and the app.

(function () {
  'use strict';

  const sb = window.supabase.createClient(window.SUPABASE_URL, window.SUPABASE_ANON_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
  });

  const BENNETT_EMAIL = /^[^@\s]+@bennett\.edu\.in$/;
  const RESEND_SECONDS = 60;

  const $ = (id) => document.getElementById(id);
  const views = { email: $('view-email'), code: $('view-code') };
  let pendingEmail = '';
  let resendTimer = null;

  // ---------- screen switching ----------
  function showAuth() {
    $('auth-card').hidden = false;
    $('app').hidden = true;
    document.body.classList.remove('app-mode');
  }

  function showApp() {
    $('auth-card').hidden = true;
    $('app').hidden = false;
    document.body.classList.add('app-mode');
  }

  function show(name) {
    showAuth();
    Object.entries(views).forEach(([key, el]) => { el.hidden = key !== name; });
    setMsg('');
  }

  function setMsg(text, kind) {
    const el = $('msg');
    el.textContent = text || '';
    el.className = 'msg' + (kind ? ' ' + kind : '');
  }

  function friendlyError(error, step) {
    console.error('[hunger-deal]', step, error);
    const text = (error && error.message ? error.message : '').toLowerCase();
    if (text.includes('api key') || text.includes('apikey') || text.includes('failed to fetch')) {
      return 'The app cannot reach Supabase. Check the URL and key in config.js.';
    }
    if (text.includes('database error') || text.includes('bennett')) {
      return 'Only @bennett.edu.in email addresses can sign up.';
    }
    if (error && (error.status === 429 || text.includes('rate limit') || text.includes('too many'))) {
      return 'Too many attempts. Wait a minute, then try again.';
    }
    if (step === 'verify' && (text.includes('expired') || text.includes('invalid'))) {
      return 'That code is wrong or has expired. Check the latest email or send a new code.';
    }
    return error && error.message ? error.message : 'Something went wrong. Try again.';
  }

  function setBusy(button, busy, label) {
    button.disabled = busy;
    if (label) button.textContent = label;
  }

  function startResendCountdown() {
    const btn = $('btn-resend');
    let left = RESEND_SECONDS;
    clearInterval(resendTimer);
    btn.disabled = true;
    btn.textContent = `Resend code in ${left}s`;
    resendTimer = setInterval(() => {
      left -= 1;
      if (left <= 0) {
        clearInterval(resendTimer);
        btn.disabled = false;
        btn.textContent = 'Resend code';
      } else {
        btn.textContent = `Resend code in ${left}s`;
      }
    }, 1000);
  }

  // ---------- sending the code ----------
  async function sendCode(email) {
    const { error } = await sb.auth.signInWithOtp({
      email,
      options: { shouldCreateUser: true },
    });
    return error;
  }

  $('view-email').addEventListener('submit', async (event) => {
    event.preventDefault();
    const email = $('email').value.trim().toLowerCase();

    if (!BENNETT_EMAIL.test(email)) {
      setMsg('Enter your Bennett email, ending in @bennett.edu.in.', 'error');
      return;
    }

    const btn = $('btn-send');
    setBusy(btn, true, 'Sending...');
    const error = await sendCode(email);
    setBusy(btn, false, 'Send code');

    if (error) {
      setMsg(friendlyError(error, 'send'), 'error');
      return;
    }
    pendingEmail = email;
    $('sent-to').textContent = email;
    $('code').value = '';
    show('code');
    startResendCountdown();
    $('code').focus();
  });

  $('btn-resend').addEventListener('click', async () => {
    if (!pendingEmail) return;
    const error = await sendCode(pendingEmail);
    if (error) {
      setMsg(friendlyError(error, 'send'), 'error');
      return;
    }
    setMsg('New code sent.', 'ok');
    startResendCountdown();
  });

  $('btn-change').addEventListener('click', () => {
    clearInterval(resendTimer);
    pendingEmail = '';
    show('email');
    $('email').focus();
  });

  // ---------- checking the code ----------
  $('view-code').addEventListener('submit', async (event) => {
    event.preventDefault();
    const token = $('code').value.replace(/\s+/g, '');
    if (!token) {
      setMsg('Enter the code from the email.', 'error');
      return;
    }

    const btn = $('btn-verify');
    setBusy(btn, true, 'Checking...');
    const { error } = await sb.auth.verifyOtp({ email: pendingEmail, token, type: 'email' });
    setBusy(btn, false, 'Verify and sign in');

    if (error) {
      setMsg(friendlyError(error, 'verify'), 'error');
      return;
    }
    // Success: onAuthStateChange below opens the app.
  });

  // ---------- signed in / signed out ----------
  function showSignedIn(user) {
    clearInterval(resendTimer);
    showApp();
    HD.main.start(sb, user);
  }

  $('btn-signout').addEventListener('click', async () => {
    await sb.auth.signOut();
  });

  sb.auth.onAuthStateChange((event, session) => {
    // setTimeout avoids calling Supabase from inside its own callback.
    setTimeout(() => {
      if (session && session.user) {
        showSignedIn(session.user);
      } else if (event === 'SIGNED_OUT') {
        HD.main.stop();
        show('email');
      }
    }, 0);
  });

  // Page load: stay signed in if a session already exists.
  (async () => {
    const { data } = await sb.auth.getSession();
    if (data.session && data.session.user) {
      showSignedIn(data.session.user);
    } else {
      show('email');
    }
  })();

})();
