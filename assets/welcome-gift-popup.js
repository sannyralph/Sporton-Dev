/* Sporton welcome gift: full-page scratch card, then email sign-up (Klaviyo client API, double opt-in list). */
(function () {
  'use strict';
  var dialog = document.getElementById('WelcomeGift');
  var cfgEl = document.getElementById('WelcomeGiftConfig');
  if (!dialog || !cfgEl || typeof dialog.showModal !== 'function') return;
  var cfg;
  try { cfg = JSON.parse(cfgEl.textContent); } catch (e) { return; }

  var KEY = 'sporton_welcome_gift';
  var params = new URLSearchParams(window.location.search);
  var preview = params.get('wg_preview') === '1';
  var lang = params.get('wg_lang') || cfg.lang || 'en';
  var t = cfg.strings[lang] || cfg.strings.en;
  if (lang === 'de') dialog.setAttribute('lang', 'de');

  function read() { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { return {}; } }
  function write(patch) {
    var s = read(); for (var k in patch) s[k] = patch[k];
    try { localStorage.setItem(KEY, JSON.stringify(s)); } catch (e) {}
    try { document.cookie = KEY + '=' + (s.subscribed ? 'subscribed' : 'seen') + ';path=/;max-age=' + (s.subscribed ? 31536000 : cfg.snoozeDays * 86400) + ';SameSite=Lax'; } catch (e) {}
  }
  function hasCookie(v) { return document.cookie.indexOf(KEY + '=' + v) !== -1; }
  if (params.get('wg_reset') === '1') {
    try { localStorage.removeItem(KEY); } catch (e) {}
    document.cookie = KEY + '=;path=/;max-age=0';
  }

  function track(name, data) {
    data = data || {}; data.lang = lang;
    try { if (window.Shopify && Shopify.analytics && Shopify.analytics.publish) Shopify.analytics.publish(name, data); } catch (e) {}
    try { (window.dataLayer = window.dataLayer || []).push(Object.assign({ event: name }, data)); } catch (e) {}
  }

  // Copy
  dialog.querySelectorAll('[data-wg-t]').forEach(function (el) { var k = el.getAttribute('data-wg-t'); if (t[k]) el.textContent = t[k]; });
  dialog.querySelectorAll('[data-wg-aria]').forEach(function (el) { var k = el.getAttribute('data-wg-aria'); if (t[k]) el.setAttribute('aria-label', t[k]); });

  var title = dialog.querySelector('.wg__title');
  var live = dialog.querySelector('[data-wg-live]');
  var canvas = dialog.querySelector('.wg__foil');
  var card = dialog.querySelector('.wg__card');
  var claimBtn = dialog.querySelector('[data-wg-claim]');
  var form = dialog.querySelector('[data-wg-form]');
  var emailInput = form.querySelector('input[name="email"]');
  var errorEl = form.querySelector('[data-wg-error]');
  var submitBtn = form.querySelector('button[type="submit"]');
  var lastFocus = null, opened = false, revealed = false, subscribed = false;

  // States: scratch (screen 1), revealed (2), form (3), success (4)
  function setState(state) {
    dialog.setAttribute('data-state', state);
    dialog.querySelectorAll('[data-wg-show]').forEach(function (el) {
      el.hidden = el.getAttribute('data-wg-show').split(' ').indexOf(state) === -1;
    });
    title.textContent = state === 'success' ? t.title_success : t.title;
  }
  setState('scratch');

  // ---- Should we show it? ----
  var state = read();
  if (!preview) {
    if (state.subscribed || hasCookie('subscribed')) return;
    if (state.closedAt && Date.now() - state.closedAt < cfg.snoozeDays * 86400000) return;
    if (!state.closedAt && hasCookie('seen')) return;
  }

  // ---- Cookie consent: wait until the banner is answered ----
  function whenConsentReady(cb) {
    if (!cfg.waitForConsent) return cb();
    var done = false;
    function go() { if (done) return; done = true; setTimeout(cb, 500); }
    function decide() {
      var cp = window.Shopify && window.Shopify.customerPrivacy;
      if (!cp) return go();
      var needsBanner = typeof cp.shouldShowBanner === 'function' ? cp.shouldShowBanner() : false;
      var c = typeof cp.currentVisitorConsent === 'function' ? cp.currentVisitorConsent() : null;
      var answered = c && c.marketing !== undefined && c.marketing !== '';
      if (!needsBanner || answered) return go();
      document.addEventListener('visitorConsentCollected', go, { once: true });
      var poll = setInterval(function () {
        if (done) return clearInterval(poll);
        var now = cp.currentVisitorConsent ? cp.currentVisitorConsent() : null;
        if (now && now.marketing !== '') { clearInterval(poll); go(); }
      }, 1000);
    }
    if (window.Shopify && window.Shopify.customerPrivacy) {
      decide();
    } else if (window.Shopify && typeof window.Shopify.loadFeatures === 'function') {
      try { window.Shopify.loadFeatures([{ name: 'consent-tracking-api', version: '0.1' }], function () { decide(); }); }
      catch (e) { go(); }
    } else { go(); }
  }

  // ---- Trigger: after delay or scroll, whichever comes first ----
  var triggered = false, timer;
  function trigger() {
    if (triggered) return; triggered = true;
    clearTimeout(timer); window.removeEventListener('scroll', onScroll);
    whenConsentReady(open);
  }
  function onScroll() {
    var max = document.documentElement.scrollHeight - window.innerHeight;
    if (max > 0 && window.scrollY / max * 100 >= cfg.scrollPercent) trigger();
  }
  timer = setTimeout(trigger, (preview ? 1 : cfg.delay) * 1000);
  if (!preview) window.addEventListener('scroll', onScroll, { passive: true });

  // ---- Open / close ----
  function open() {
    if (opened) return;
    if (document.querySelector('dialog[open]:not(#WelcomeGift)')) { setTimeout(open, 4000); return; }
    opened = true; lastFocus = document.activeElement;
    dialog.showModal();
    document.documentElement.classList.add('wg-lock');
    requestAnimationFrame(setupFoil);
    write({ shownAt: Date.now() });
    track('welcome_gift_popup_shown');
  }
  function close() { if (dialog.open) dialog.close(); }
  dialog.addEventListener('close', function () {
    document.documentElement.classList.remove('wg-lock');
    if (!subscribed) { write({ closedAt: Date.now() }); track('welcome_gift_popup_closed', { step: dialog.getAttribute('data-state') }); }
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  });
  dialog.querySelectorAll('[data-wg-close]').forEach(function (b) { b.addEventListener('click', close); });

  // ---- Scratch foil ----
  var ctx = null, w = 0, h = 0, scratching = false, last = null, moves = 0;
  function setupFoil() {
    if (revealed || !canvas) return;
    try { ctx = canvas.getContext('2d'); } catch (e) { ctx = null; }
    if (!ctx) { canvas.hidden = true; return; } // the Claim button still reveals the gift
    var r = card.getBoundingClientRect(), dpr = Math.min(window.devicePixelRatio || 1, 2);
    w = r.width; h = r.height;
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    var g = ctx.createLinearGradient(0, 0, w, h);
    g.addColorStop(0, '#1d1d1d'); g.addColorStop(0.5, '#3b3b3b'); g.addColorStop(1, '#1d1d1d');
    ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = 'rgba(255,255,255,0.07)'; ctx.lineWidth = 8;
    for (var x = -h; x < w; x += 20) { ctx.beginPath(); ctx.moveTo(x, h); ctx.lineTo(x + h, 0); ctx.stroke(); }
    var ff = getComputedStyle(dialog).fontFamily || 'sans-serif';
    ctx.fillStyle = '#ffffff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = '600 20px ' + ff; ctx.fillText(t.foil, w / 2, h / 2);
  }
  function pos(e) { var r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }
  function scratch(p) {
    ctx.globalCompositeOperation = 'destination-out';
    ctx.strokeStyle = '#000'; ctx.lineWidth = 44; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.beginPath(); ctx.moveTo(last ? last.x : p.x, last ? last.y : p.y); ctx.lineTo(p.x + 0.1, p.y + 0.1); ctx.stroke();
    last = p;
    if (++moves % 6 === 0) checkCleared();
  }
  function checkCleared() {
    try {
      var d = ctx.getImageData(0, 0, canvas.width, canvas.height).data, clear = 0, total = 0;
      for (var i = 3; i < d.length; i += 64) { total++; if (d[i] === 0) clear++; }
      if (clear / total > 0.45) reveal('scratch');
    } catch (e) { reveal('scratch'); }
  }
  if (canvas) {
    canvas.addEventListener('pointerdown', function (e) {
      if (!ctx || revealed) return; scratching = true; last = null;
      try { canvas.setPointerCapture(e.pointerId); } catch (err) {}
      if (moves === 0) track('welcome_gift_scratch_started');
      scratch(pos(e)); e.preventDefault();
    });
    canvas.addEventListener('pointermove', function (e) { if (scratching && !revealed) { scratch(pos(e)); e.preventDefault(); } });
    ['pointerup', 'pointercancel', 'pointerleave'].forEach(function (ev) {
      canvas.addEventListener(ev, function () { if (scratching) { scratching = false; last = null; if (ctx && !revealed) checkCleared(); } });
    });
  }
  window.addEventListener('resize', function () { if (opened && !revealed && moves === 0) setupFoil(); });

  function reveal(how) {
    if (revealed) return; revealed = true;
    if (canvas) { canvas.classList.add('is-cleared'); setTimeout(function () { canvas.hidden = true; }, 500); }
    setState('revealed');
    live.textContent = t.announce + (cfg.showFairLine ? ' ' + t.announce_fair : '');
    track('welcome_gift_revealed', { method: how });
  }

  // Claim button: on screen 1 it reveals the gift (keyboard and screen-reader path). On screen 2 it opens the email step.
  claimBtn.addEventListener('click', function () {
    if (!revealed) { reveal('button'); return; }
    setState('form');
    track('welcome_gift_claimed');
    emailInput.focus();
  });

  // ---- Form ----
  function showError(msg, input) {
    errorEl.textContent = msg || '';
    emailInput.removeAttribute('aria-invalid');
    if (input) { input.setAttribute('aria-invalid', 'true'); input.focus(); }
  }
  function klaviyo(path, body) {
    return fetch('https://a.klaviyo.com/client/' + path + '/?company_id=' + encodeURIComponent(cfg.companyId), {
      method: 'POST',
      headers: { 'Content-Type': 'application/vnd.api+json', 'Accept': 'application/vnd.api+json', 'revision': '2025-01-15' },
      body: JSON.stringify(body)
    });
  }
  form.addEventListener('submit', function (e) {
    e.preventDefault();
    var email = (emailInput.value || '').trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return showError(t.err_email, emailInput);
    showError('');
    var subscription = { data: { type: 'subscription', attributes: { custom_source: 'Welcome gift popup (scratch)', profile: { data: { type: 'profile', attributes: { email: email, subscriptions: { email: { marketing: { consent: 'SUBSCRIBED' } } } } } } }, relationships: { list: { data: { type: 'list', id: cfg.listId } } } } };
    var profile = { data: { type: 'profile', attributes: { email: email, properties: { welcome_gift_offer: cfg.offerId, welcome_gift_language: lang, welcome_gift_signup_page: location.pathname } } } };

    submitBtn.setAttribute('aria-busy', 'true'); submitBtn.disabled = true; submitBtn.textContent = t.sending;
    var done = function () {
      subscribed = true; write({ subscribed: true, subscribedAt: Date.now() });
      setState('success'); live.textContent = t.title_success + '. ' + t.success_text;
      title.focus();
      track('welcome_gift_signed_up');
    };
    var fail = function () {
      submitBtn.removeAttribute('aria-busy'); submitBtn.disabled = false; submitBtn.textContent = t.submit;
      showError(t.err_network);
    };
    if (cfg.testMode) {
      if (window.console) console.info('[Sporton welcome gift] Test mode. Nothing was sent. Payloads:', subscription, profile);
      return setTimeout(done, 600);
    }
    klaviyo('subscriptions', subscription).then(function (res) {
      if (!res.ok) throw new Error('Klaviyo ' + res.status);
      klaviyo('profiles', profile).catch(function () {});
      done();
    }).catch(fail);
  });
})();
