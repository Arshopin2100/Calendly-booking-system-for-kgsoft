(() => {
  const state = {
    config: null, product: null,
    tz: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    year: 0, month: 0,                 // month being viewed (0-based)
    slotsByDay: new Map(),             // 'YYYY-MM-DD' (visitor tz) -> [iso]
    day: null, slot: null,
    prefill: {},                       // from the link: name, email, phone, company, ref (CRM lead number)
  };
  {
    const q = new URLSearchParams(location.search);
    for (const k of ['name', 'email', 'phone', 'company', 'ref']) {
      const v = (q.get(k) || '').trim();
      if (v) state.prefill[k] = v.slice(0, k === 'email' ? 200 : 120);
    }
  }
  const pad = (n) => String(n).padStart(2, '0');
  const initials = (name) => {
    const w = name.trim().split(/\s+/);
    return (w.length > 1 ? w[0][0] + w[1][0] : name.slice(0, 2)).toUpperCase();
  };
  const ymd = (y, m, d) => `${y}-${pad(m + 1)}-${pad(d)}`;

  // ---------- Step 1: products ----------
  async function init() {
    try {
      state.config = await api('/api/config');
    } catch (e) {
      $('#products').innerHTML = `<div class="error">Could not load products: ${esc(e.message)}</div>`;
      return;
    }
    const { companyName, products } = state.config;
    document.title = `Book a Demo — ${companyName}`;

    $('#products').innerHTML = products.length ? products.map((p) => `
      <button class="product" style="--c:${esc(p.color)}" data-id="${esc(p.id)}">
        <div class="badge">${esc(initials(p.name))}</div>
        <h3>${esc(p.name)}</h3>
        <div class="meta">⏱ ${p.durationMinutes} min · ${esc(p.tagline || 'Demo')}</div>
        <p>${esc(p.description)}</p>
        <span class="go">Book a demo <span aria-hidden="true">→</span></span>
      </button>`).join('') : '<div class="card loading" style="grid-column:1/-1">No demos are available right now. Please check back soon.</div>';
    $('#products').addEventListener('click', (e) => {
      const btn = e.target.closest('.product');
      if (btn) selectProduct(btn.dataset.id);
    });

    initTzSelect();
    const pre = new URLSearchParams(location.search).get('product');
    if (pre) {
      const match = products.find((p) => p.id === pre || p.name.toLowerCase() === pre.toLowerCase());
      if (match) selectProduct(match.id, true);
    }
  }

  function initTzSelect() {
    const zones = (Intl.supportedValuesOf && Intl.supportedValuesOf('timeZone')) || [];
    if (!zones.includes(state.tz)) zones.unshift(state.tz);
    $('#tz').innerHTML = zones.map((z) => `<option ${z === state.tz ? 'selected' : ''}>${esc(z)}</option>`).join('');
    $('#tz').addEventListener('change', (e) => { state.tz = e.target.value; state.day = null; state.slot = null; loadMonth(); });
  }

  function show(id) {
    for (const s of ['#step-products', '#step-schedule', '#step-done']) $(s).classList.toggle('hidden', s !== id);
    const wrap = document.querySelector('.wrap');
    if (window.scrollY > wrap.offsetTop) window.scrollTo({ top: Math.max(0, wrap.offsetTop - 140), behavior: 'smooth' });
  }

  // ---------- Step 2: calendar ----------
  async function selectProduct(id, fromUrl) {
    const p = state.config.products.find((x) => x.id === id);
    if (!p) return;
    state.product = p; state.day = null; state.slot = null;
    document.documentElement.style.setProperty('--accent', p.color);
    $('#side-company').textContent = state.config.companyName;
    $('#side-name').textContent = `${p.name} Demo`;
    $('#side-duration').textContent = `${p.durationMinutes} min`;
    $('#side-location').textContent = p.location || 'Online';
    $('#side-desc').textContent = p.description || '';
    $('#side-when').classList.add('hidden');
    $('#pick-panel').classList.remove('hidden');
    $('#form-panel').classList.add('hidden');
    if (!fromUrl) history.replaceState(null, '', `?product=${encodeURIComponent(p.id)}`);
    show('#step-schedule');

    const now = new Date();
    state.year = now.getFullYear(); state.month = now.getMonth();
    await loadMonth();
    // Jump ahead to the first month that has open slots.
    for (let i = 0; i < 2 && state.slotsByDay.size === 0; i++) { shiftMonth(1, false); await loadMonth(); }
  }

  function shiftMonth(delta) {
    const d = new Date(state.year, state.month + delta, 1);
    state.year = d.getFullYear(); state.month = d.getMonth();
  }

  async function loadMonth() {
    const { year, month } = state;
    const last = new Date(year, month + 1, 0).getDate();
    $('#month-label').textContent = new Date(year, month, 1).toLocaleString(undefined, { month: 'long', year: 'numeric' });
    renderCalendar(true);
    try {
      const data = await api(`/api/availability?product=${encodeURIComponent(state.product.id)}&from=${ymd(year, month, 1)}&to=${ymd(year, month, last)}`);
      if (year !== state.year || month !== state.month) return; // user moved on
      state.slotsByDay = new Map();
      const prefix = `${year}-${pad(month + 1)}-`;
      for (const iso of data.slots) {
        const day = ymdIn(iso, state.tz);
        if (!day.startsWith(prefix)) continue;
        if (!state.slotsByDay.has(day)) state.slotsByDay.set(day, []);
        state.slotsByDay.get(day).push(iso);
      }
    } catch (e) {
      state.slotsByDay = new Map();
    }
    renderCalendar(false);
    renderTimes();
  }

  function renderCalendar(loading) {
    const { year, month } = state;
    const first = new Date(year, month, 1).getDay();
    const days = new Date(year, month + 1, 0).getDate();
    const today = ymdIn(Date.now(), state.tz);
    const dows = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'].map((d) => `<div class="dow">${d}</div>`).join('');
    let cells = '';
    for (let i = 0; i < first; i++) cells += '<div></div>';
    for (let d = 1; d <= days; d++) {
      const key = ymd(year, month, d);
      const avail = !loading && state.slotsByDay.has(key);
      const cls = ['day', avail && 'avail', key === state.day && 'sel', key === today && 'today'].filter(Boolean).join(' ');
      cells += `<button class="${cls}" data-day="${key}" ${avail ? '' : 'disabled'}>${d}</button>`;
    }
    $('#cal').innerHTML = dows + cells;
    const now = new Date();
    $('#prev').disabled = year < now.getFullYear() || (year === now.getFullYear() && month <= now.getMonth());
  }

  function renderTimes() {
    const list = state.day && state.slotsByDay.get(state.day);
    $('#pick').classList.toggle('no-times', !list);
    $('#times').classList.toggle('hidden', !list);
    if (!list) return;
    const label = new Date(list[0]).toLocaleDateString(undefined, { timeZone: state.tz, weekday: 'long', month: 'long', day: 'numeric' });
    $('#times').innerHTML = `<div class="date-label">${esc(label)}</div>` + list.map((iso) => `
      <div class="slot ${iso === state.slot ? 'sel' : ''}">
        <button class="time" data-slot="${iso}">${esc(fmtTime(iso, state.tz))}</button>
        ${iso === state.slot ? '<button class="next">Next</button>' : ''}
      </div>`).join('');
  }

  $('#cal').addEventListener('click', (e) => {
    const b = e.target.closest('.day.avail');
    if (!b) return;
    state.day = b.dataset.day; state.slot = null;
    renderCalendar(false); renderTimes();
  });
  $('#times').addEventListener('click', (e) => {
    if (e.target.closest('.next')) return showForm();
    const b = e.target.closest('button.time');
    if (b) { state.slot = b.dataset.slot; renderTimes(); }
  });
  $('#prev').addEventListener('click', () => { shiftMonth(-1); state.day = null; loadMonth(); });
  $('#next').addEventListener('click', () => { shiftMonth(1); state.day = null; loadMonth(); });
  $('#back').addEventListener('click', () => {
    if (!$('#form-panel').classList.contains('hidden')) {
      $('#form-panel').classList.add('hidden');
      $('#pick-panel').classList.remove('hidden');
      $('#side-when').classList.add('hidden');
      return;
    }
    history.replaceState(null, '', location.pathname);
    document.documentElement.style.removeProperty('--accent');
    show('#step-products');
  });

  // ---------- Step 3: details ----------
  function whenText(iso) {
    const end = new Date(Date.parse(iso) + state.product.durationMinutes * 60000).toISOString();
    return `${fmtTime(iso, state.tz)} – ${fmtTime(end, state.tz)}, ${new Date(iso).toLocaleDateString(undefined, { timeZone: state.tz, weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}`;
  }

  function showForm() {
    $('#pick-panel').classList.add('hidden');
    $('#form-panel').classList.remove('hidden');
    $('#side-when').classList.remove('hidden');
    $('#side-when-text').textContent = whenText(state.slot) + ` (${state.tz})`;
    $('#form-error').classList.add('hidden');
    for (const k of ['name', 'email', 'phone', 'company']) {
      const el = $('#f-' + k);
      if (state.prefill[k] && !el.value) el.value = state.prefill[k];
    }
    const firstEmpty = ['name', 'email', 'phone'].map((k) => $('#f-' + k)).find((el) => !el.value);
    (firstEmpty || $('#f-notes')).focus();
  }

  $('#form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    const err = $('#form-error');
    const fail = (msg) => { err.textContent = msg; err.classList.remove('hidden'); };
    if (!f.name.trim()) return fail('Please enter your name.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email.trim())) return fail('Please enter a valid email address.');
    const phone = f.phone.replace(/[\s\-().]/g, '').replace(/^00/, '+');
    if (!/^\+\d{8,15}$/.test(phone)) return fail('Please enter your WhatsApp number with country code, e.g. +971 50 123 4567.');

    $('#submit').disabled = true; $('#submit').textContent = 'Scheduling…';
    try {
      const res = await api('/api/bookings', { method: 'POST', body: { ...f, productId: state.product.id, start: state.slot, timezone: state.tz, ref: state.prefill.ref || '' } });
      showDone(res, f);
    } catch (ex) {
      fail(ex.message);
      if (ex.status === 409) {           // slot taken: refresh and send back to calendar
        state.slot = null;
        setTimeout(() => { $('#back').click(); loadMonth(); }, 1800);
      }
    } finally {
      $('#submit').disabled = false; $('#submit').textContent = 'Schedule Demo';
    }
  });

  // ---------- Step 4: done ----------
  function showDone(res, f) {
    const b = res.booking;
    $('#done-msg').textContent = res.emailSent
      ? `Confirmation and reminders will be sent to ${b.email} and your WhatsApp.`
      : `We look forward to showing you ${b.product.name}. Save the event to your calendar below.`;
    $('#done-summary').innerHTML = `
      <div><strong>${esc(b.product.name)} Demo</strong></div>
      <div>👤 ${esc(b.name)}${f.company ? ' · ' + esc(f.company) : ''}</div>
      <div>📅 ${esc(whenText(b.start))}</div>
      <div>🌐 ${esc(state.tz)}</div>
      <div>📍 ${b.meetingUrl ? `<a href="${esc(b.meetingUrl)}" target="_blank" rel="noopener">${esc(b.meetingUrl)}</a>` : esc(b.product.location || 'Online')}</div>`;
    $('#join').classList.toggle('hidden', !b.meetingUrl);
    if (b.meetingUrl) $('#join').href = b.meetingUrl;
    $('#gcal').classList.toggle('ghost', Boolean(b.meetingUrl));
    $('#gcal').href = b.googleCalendarUrl;
    $('#ics').href = `/api/bookings/${encodeURIComponent(res.token)}/ics`;
    $('#manage').href = res.manageUrl;
    $('#form').reset();
    show('#step-done');
  }

  init();
})();
