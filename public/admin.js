(() => {
  let token = sessionStorage.getItem('adminToken');
  let bookings = [], products = [], settings = null, bizTz = 'UTC', googleOn = false, crmOn = false, integ = null;
  const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

  const call = (url, opts = {}) => api(url, { ...opts, headers: { Authorization: `Bearer ${token}` } }).catch((e) => {
    if (e.status === 401) { logout(); }
    throw e;
  });
  function toast(msg) {
    const t = document.createElement('div'); t.className = 'toast'; t.textContent = msg;
    document.body.appendChild(t); setTimeout(() => t.remove(), 2200);
  }
  function logout() { token = null; sessionStorage.removeItem('adminToken'); $('#app').classList.add('hidden'); $('#admin-nav').classList.add('hidden'); $('#login').classList.remove('hidden'); }

  // KG Soft logo palette for product colours
  const PALETTE = ['#025c8e', '#0e2a5c', '#9133a1', '#e56193', '#d2186c', '#e07a1f', '#008b9e', '#32ceb6'];
  $('#swatches').innerHTML = PALETTE.map((c) => `<button type="button" title="${c}" data-sw="${c}" style="background:${c}"></button>`).join('');
  $('#swatches').addEventListener('click', (e) => { if (e.target.dataset.sw) $('#prod-form').color.value = e.target.dataset.sw; });

  // ---------- Login ----------
  $('#login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      token = (await api('/api/admin/login', { method: 'POST', body: { password: $('#pw').value } })).token;
      sessionStorage.setItem('adminToken', token);
      start();
    } catch (err) { $('#login-err').textContent = err.message; $('#login-err').classList.remove('hidden'); }
  });
  $('#logout').onclick = (e) => { e.preventDefault(); logout(); };

  async function start() {
    try { await Promise.all([loadBookings(), loadProducts(), loadSettings()]); }
    catch { return; }
    $('#login').classList.add('hidden'); $('#app').classList.remove('hidden'); $('#admin-nav').classList.remove('hidden');
  }

  // ---------- Tabs ----------
  document.querySelector('.tabs').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    document.querySelectorAll('.tabs button').forEach((x) => x.classList.toggle('on', x === b));
    for (const t of ['bookings', 'products', 'availability', 'integrations']) $('#tab-' + t).classList.toggle('hidden', t !== b.dataset.tab);
    if (b.dataset.tab === 'bookings') loadBookings();
    if (b.dataset.tab === 'integrations') loadIntegrations();
  });

  // ---------- Bookings ----------
  async function loadBookings() {
    const data = await call('/api/admin/bookings');
    bookings = data.bookings; bizTz = data.timezone; googleOn = data.googleConnected; crmOn = data.crmEnabled;
    $('#email-status').textContent = [
      googleOn ? 'Google Calendar + Meet: connected.' : 'Google Calendar + Meet: not connected (see Integrations).',
      crmOn ? 'CRM webhooks: on.' : 'CRM webhooks: off (see Integrations).',
      data.emailEnabled ? 'SMTP email: on.' : '',
    ].filter(Boolean).join(' ');
    renderBookings();
  }

  function filtered() {
    const when = $('#f-when').value, pid = $('#f-product').value, q = $('#f-search').value.trim().toLowerCase();
    const now = Date.now();
    let list = bookings.filter((b) => {
      if (pid && b.productId !== pid) return false;
      if (when === 'upcoming' && (b.status !== 'confirmed' || Date.parse(b.end) < now)) return false;
      if (when === 'past' && (b.status !== 'confirmed' || Date.parse(b.end) >= now)) return false;
      if (when === 'cancelled' && b.status !== 'cancelled') return false;
      if (q && ![b.name, b.email, b.company, b.phone, b.productName].join(' ').toLowerCase().includes(q)) return false;
      return true;
    });
    if (when === 'past' || when === 'cancelled') list = list.reverse();
    return list;
  }

  function renderBookings() {
    const now = Date.now();
    const upcoming = bookings.filter((b) => b.status === 'confirmed' && Date.parse(b.end) >= now);
    const week = upcoming.filter((b) => Date.parse(b.start) < now + 7 * 864e5);
    const thisMonth = bookings.filter((b) => b.createdAt && new Date(b.createdAt).getMonth() === new Date().getMonth() && new Date(b.createdAt).getFullYear() === new Date().getFullYear());
    $('#stats').innerHTML = [
      [upcoming.length, 'Upcoming demos'], [week.length, 'In the next 7 days'],
      [thisMonth.length, 'Booked this month'], [bookings.filter((b) => b.status === 'cancelled').length, 'Cancelled'],
    ].map(([n, l]) => `<div class="card stat"><b>${n}</b><span>${l}</span></div>`).join('');

    const color = (pid) => (products.find((p) => p.id === pid) || {}).color || '#9ca3af';
    const list = filtered();
    $('#rows').innerHTML = list.length ? list.map((b) => {
      const past = Date.parse(b.end) < now;
      const status = b.status === 'cancelled' ? 'cancelled' : past ? 'past' : 'confirmed';
      return `<tr>
        <td><strong>${esc(fmtDateTime(b.start, bizTz, { weekday: 'short', year: undefined, month: 'short' }))}</strong><br>
          <span class="muted" style="font-size:12px">${esc(bizTz)} · customer in ${esc(b.timezone)}</span></td>
        <td><span class="dot" style="background:${esc(color(b.productId))}"></span>${esc(b.productName)}
          ${b.meetingUrl ? `<br><a href="${esc(b.meetingUrl)}" target="_blank" rel="noopener" style="font-size:13px">Google Meet ↗</a>`
            : b.status === 'confirmed' && !past && googleOn ? `<br><button class="link-btn" style="font-size:13px" data-meet="${b.id}" title="${esc(b.meetingError || '')}">+ Create Meet</button>` : ''}</td>
        <td><strong>${esc(b.name)}</strong>${b.company ? `<br>${esc(b.company)}` : ''}<br>
          <a href="mailto:${esc(b.email)}">${esc(b.email)}</a>${b.phone ? `<br>${esc(b.phone)}` : ''}</td>
        <td class="notes">${esc(b.notes || '')}${b.cancelReason ? `<br><em>Cancel reason: ${esc(b.cancelReason)}</em>` : ''}</td>
        <td><span class="pill ${status}">${status}</span>${b.cancelledBy ? `<br><span class="muted" style="font-size:12px">by ${esc(b.cancelledBy)}</span>` : ''}</td>
        <td style="white-space:nowrap">${b.status === 'confirmed' && !past ? `<button class="btn ghost sm" data-cancel="${b.id}">Cancel</button>` : `<button class="btn ghost sm" data-delete="${b.id}">Delete</button>`}</td>
      </tr>`;
    }).join('') : '<tr><td colspan="6" class="muted" style="text-align:center;padding:30px">No bookings to show.</td></tr>';
  }

  ['#f-when', '#f-product'].forEach((s) => $(s).addEventListener('change', renderBookings));
  $('#f-search').addEventListener('input', renderBookings);
  $('#rows').addEventListener('click', async (e) => {
    const c = e.target.closest('[data-cancel]'), d = e.target.closest('[data-delete]'), m = e.target.closest('[data-meet]');
    if (m) {
      m.disabled = true;
      try { await call(`/api/admin/bookings/${m.dataset.meet}/meeting`, { method: 'POST' }); toast('Google Meet created'); }
      catch (err) { toast(err.message); }
      return loadBookings();
    }
    if (c) {
      const reason = prompt('Cancel this demo? The customer will be notified if email is configured.\n\nReason (optional):');
      if (reason === null) return;
      await call(`/api/admin/bookings/${c.dataset.cancel}/cancel`, { method: 'POST', body: { reason } });
      toast('Booking cancelled'); loadBookings();
    } else if (d) {
      if (!confirm('Permanently delete this booking record?')) return;
      await call(`/api/admin/bookings/${d.dataset.delete}`, { method: 'DELETE' });
      toast('Deleted'); loadBookings();
    }
  });

  $('#export').onclick = () => {
    const cols = ['start', 'end', 'productName', 'name', 'email', 'company', 'phone', 'notes', 'status', 'timezone', 'createdAt'];
    const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const csv = [cols.join(','), ...filtered().map((b) => cols.map((c) => cell(b[c])).join(','))].join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    a.download = `demo-bookings-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
  };

  // ---------- Products ----------
  async function loadProducts() {
    products = (await call('/api/admin/products')).products;
    $('#f-product').innerHTML = '<option value="">All products</option>' + products.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');
    $('#prod-rows').innerHTML = products.map((p) => {
      const link = `${location.origin}/?product=${encodeURIComponent(p.id)}`;
      return `<tr class="prod-row">
        <td><span class="dot" style="background:${esc(p.color)}"></span><strong>${esc(p.name)}</strong><br><span class="muted" style="font-size:13px">${esc(p.tagline || '')}</span></td>
        <td>${p.durationMinutes} min</td>
        <td>${p.active ? '✅ Yes' : '— Hidden'}</td>
        <td><button class="link-btn" data-copy="${esc(link)}">Copy link</button></td>
        <td style="white-space:nowrap"><button class="btn ghost sm" data-edit="${p.id}">Edit</button> <button class="btn ghost sm" data-del="${p.id}">Delete</button></td>
      </tr>`;
    }).join('') || '<tr><td colspan="5" class="muted">No products yet.</td></tr>';
    if (bookings.length) renderBookings();
  }

  let editing = null;
  function openProduct(p) {
    editing = p;
    const f = $('#prod-form');
    $('#prod-title').textContent = p ? `Edit ${p.name}` : 'Add product';
    f.name.value = p?.name || ''; f.tagline.value = p?.tagline || 'Product demo';
    f.durationMinutes.value = p?.durationMinutes || 30; f.color.value = p?.color || '#025c8e';
    f.location.value = p?.location ?? 'Online meeting (link sent after booking)';
    f.description.value = p?.description || ''; f.active.checked = p ? p.active : true;
    $('#prod-err').classList.add('hidden');
    $('#prod-dialog').showModal();
  }
  $('#add-product').onclick = () => openProduct(null);
  $('#prod-cancel').onclick = () => $('#prod-dialog').close();
  $('#prod-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    const body = { name: f.name.value, tagline: f.tagline.value, durationMinutes: +f.durationMinutes.value, color: f.color.value,
      location: f.location.value, description: f.description.value, active: f.active.checked };
    try {
      if (editing) await call(`/api/admin/products/${editing.id}`, { method: 'PUT', body });
      else await call('/api/admin/products', { method: 'POST', body });
      $('#prod-dialog').close(); toast('Product saved'); loadProducts();
    } catch (err) { $('#prod-err').textContent = err.message; $('#prod-err').classList.remove('hidden'); }
  });
  $('#prod-rows').addEventListener('click', async (e) => {
    const ed = e.target.closest('[data-edit]'), del = e.target.closest('[data-del]'), cp = e.target.closest('[data-copy]');
    if (ed) openProduct(products.find((p) => p.id === ed.dataset.edit));
    if (del) {
      const p = products.find((x) => x.id === del.dataset.del);
      if (!confirm(`Delete ${p.name}? Existing bookings are kept. (Tip: untick "Show on booking page" to hide it instead.)`)) return;
      await call(`/api/admin/products/${p.id}`, { method: 'DELETE' }); toast('Deleted'); loadProducts();
    }
    if (cp) { navigator.clipboard.writeText(cp.dataset.copy).then(() => toast('Link copied'), () => prompt('Copy this link:', cp.dataset.copy)); }
  });

  // ---------- Availability ----------
  async function loadSettings() {
    settings = (await call('/api/admin/settings')).settings;
    const f = $('#settings-form');
    f.companyName.value = settings.companyName;
    const zones = (Intl.supportedValuesOf && Intl.supportedValuesOf('timeZone')) || [settings.timezone];
    if (!zones.includes(settings.timezone)) zones.unshift(settings.timezone);
    $('#s-tz').innerHTML = zones.map((z) => `<option ${z === settings.timezone ? 'selected' : ''}>${esc(z)}</option>`).join('');
    for (const k of ['slotIntervalMinutes', 'bufferMinutes', 'minNoticeHours', 'maxDaysAhead']) f[k].value = settings[k];
    renderWeek(); renderBlocked();
  }

  function renderWeek() {
    $('#week').innerHTML = [1, 2, 3, 4, 5, 6, 0].map((d) => {
      const ranges = settings.weeklyHours[d] || [];
      return `<div class="d" data-day="${d}">
        <label style="display:flex;gap:8px;align-items:center;font-weight:600"><input type="checkbox" data-toggle="${d}" ${ranges.length ? 'checked' : ''}> ${DAYS[d]}</label>
        <div class="ranges">${ranges.length ? ranges.map((r, i) => `
          <div class="r"><input type="time" value="${esc(r.start)}" data-d="${d}" data-i="${i}" data-k="start"> – <input type="time" value="${esc(r.end)}" data-d="${d}" data-i="${i}" data-k="end">
            <button type="button" class="link-btn" data-rm="${d}:${i}" title="Remove">✕</button></div>`).join('')
          + `<div><button type="button" class="link-btn" data-addr="${d}">+ Add hours</button></div>`
          : '<span class="muted">Unavailable</span>'}</div></div>`;
    }).join('');
  }
  $('#week').addEventListener('input', (e) => {
    const el = e.target;
    if (el.dataset.k) settings.weeklyHours[el.dataset.d][el.dataset.i][el.dataset.k] = el.value;
  });
  $('#week').addEventListener('click', (e) => {
    const t = e.target;
    if (t.dataset.toggle !== undefined) {
      settings.weeklyHours[t.dataset.toggle] = t.checked ? [{ start: '09:00', end: '17:00' }] : [];
      renderWeek();
    } else if (t.dataset.rm) {
      const [d, i] = t.dataset.rm.split(':'); settings.weeklyHours[d].splice(+i, 1); renderWeek();
    } else if (t.dataset.addr !== undefined) {
      const list = settings.weeklyHours[t.dataset.addr];
      const lastEnd = list.length ? list[list.length - 1].end : '09:00';
      list.push({ start: lastEnd, end: lastEnd < '17:00' ? '17:00' : '20:00' }); renderWeek();
    }
  });

  function renderBlocked() {
    $('#blocked').innerHTML = settings.blockedDates.map((d) =>
      `<span class="chip">${esc(new Date(d + 'T12:00:00Z').toLocaleDateString(undefined, { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }))}<button type="button" data-unblock="${esc(d)}">✕</button></span>`).join('')
      || '<span class="muted" style="font-size:14px">No days blocked.</span>';
  }
  $('#block-add').onclick = () => {
    const v = $('#block-date').value;
    if (v && !settings.blockedDates.includes(v)) { settings.blockedDates.push(v); settings.blockedDates.sort(); renderBlocked(); }
  };
  $('#blocked').addEventListener('click', (e) => {
    const d = e.target.dataset.unblock;
    if (d) { settings.blockedDates = settings.blockedDates.filter((x) => x !== d); renderBlocked(); }
  });

  $('#settings-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    const body = { companyName: f.companyName.value, timezone: f.timezone.value, weeklyHours: settings.weeklyHours, blockedDates: settings.blockedDates };
    for (const k of ['slotIntervalMinutes', 'bufferMinutes', 'minNoticeHours', 'maxDaysAhead']) body[k] = +f[k].value;
    try {
      settings = (await call('/api/admin/settings', { method: 'PUT', body })).settings;
      $('#settings-err').classList.add('hidden'); toast('Availability saved');
    } catch (err) { $('#settings-err').textContent = err.message; $('#settings-err').classList.remove('hidden'); }
  });

  // ---------- Integrations ----------
  const remLabel = (m) => m % 1440 === 0 ? `${m / 1440} day${m === 1440 ? '' : 's'}` : m % 60 === 0 ? `${m / 60} hour${m === 60 ? '' : 's'}` : `${m} min`;

  async function loadIntegrations() {
    integ = await call('/api/admin/integrations');
    const g = integ.google;
    const gs = $('#g-status');
    gs.className = 'status ' + (g.connected ? 'on' : g.configured ? 'warn' : '');
    gs.textContent = g.connected ? `Connected${g.email ? ' as ' + g.email : ''}` : g.configured ? 'Not connected' : 'Not set up';
    if (!g.configured) {
      $('#g-body').innerHTML = `<p style="margin:0;font-size:14px">To turn this on, create a Google OAuth client (see README, “Google Calendar + Meet”) and set
        <code>GOOGLE_CLIENT_ID</code> and <code>GOOGLE_CLIENT_SECRET</code> on the server. Use this redirect URI:<br><code>${esc(g.redirectUri)}</code></p>`;
    } else {
      $('#g-body').innerHTML = `
        ${g.lastError ? `<p class="error" style="margin-top:0">Last Google error: ${esc(g.lastError.message)}</p>` : ''}
        <div class="grid2">
          <div class="fld"><label>Calendar for demo events</label><input id="g-cal" value="${esc(g.calendarId)}" placeholder="primary">
            <small><code>primary</code> = the main calendar of the connected account, or paste a calendar ID.</small></div>
          <div class="fld"><label>Also block time from these calendars</label><input id="g-busy" value="${esc(g.busyCalendars.join(', '))}" placeholder="colleague@kgsoft.com, team-calendar-id">
            <small>Comma-separated. The connected account must be able to see their free/busy.</small></div>
        </div>
        <div class="fld"><label style="display:flex;gap:8px;align-items:center;font-weight:500"><input type="checkbox" id="g-invite" style="width:auto" ${integ.googleInviteCustomer ? 'checked' : ''}>
          Also send the customer a Google Calendar invite (off = your CRM handles all customer messages)</label></div>
        <div class="inline">
          ${g.connected ? '<button class="btn" id="g-save">Save calendar settings</button><button class="btn ghost" id="g-disconnect">Disconnect</button>'
            : '<button class="btn" id="g-connect">Connect Google Calendar</button>'}
        </div>`;
      $('#g-connect')?.addEventListener('click', async () => { location.href = (await call('/api/admin/google/connect')).url; });
      $('#g-disconnect')?.addEventListener('click', async () => {
        if (!confirm('Disconnect Google Calendar? New bookings will no longer get Meet links or block calendar time.')) return;
        await call('/api/admin/google/disconnect', { method: 'POST' }); toast('Disconnected'); loadIntegrations();
      });
      $('#g-save')?.addEventListener('click', async () => {
        await call('/api/admin/integrations', { method: 'PUT', body: {
          google: { calendarId: $('#g-cal').value.trim(), busyCalendars: $('#g-busy').value.split(',').map((x) => x.trim()).filter(Boolean) },
          googleInviteCustomer: $('#g-invite').checked } });
        toast('Saved'); loadIntegrations();
      });
    }

    const f = $('#crm-form');
    for (const k of ['webhookUrl', 'secret', 'authHeaderName', 'authHeaderValue']) f[k].value = integ.crm[k] || '';
    if (integ.crm.envUrl) f.webhookUrl.placeholder = `${integ.crm.envUrl} (from server .env)`;
    f.requirePhone.checked = integ.requirePhone;
    $('#crm-status').className = 'status ' + (integ.crm.enabled ? 'on' : '');
    $('#crm-status').textContent = integ.crm.enabled ? 'Sending' : 'Off';
    renderReminders();
    renderDeliveries();
    $('#sample').textContent = JSON.stringify(samplePayload(), null, 2);
  }

  function renderReminders() {
    const list = integ.reminderMinutesBefore;
    $('#rem-chips').innerHTML = list.map((m) => `<span class="chip">${remLabel(m)} before<button type="button" data-rem="${m}">✕</button></span>`).join('')
      || '<span class="muted" style="font-size:14px">No reminders.</span>';
  }
  $('#rem-add').onclick = () => {
    const m = Math.round(+$('#rem-val').value * +$('#rem-unit').value);
    if (m >= 5 && !integ.reminderMinutesBefore.includes(m)) { integ.reminderMinutesBefore.push(m); integ.reminderMinutesBefore.sort((a, b) => b - a); renderReminders(); }
    else if (m < 5) toast('Minimum is 5 minutes');
  };
  $('#rem-chips').addEventListener('click', (e) => {
    const m = e.target.dataset.rem;
    if (m) { integ.reminderMinutesBefore = integ.reminderMinutesBefore.filter((x) => x !== +m); renderReminders(); }
  });
  $('#gen-secret').onclick = () => {
    const a = new Uint8Array(24); crypto.getRandomValues(a);
    $('#crm-form').secret.value = Array.from(a, (x) => x.toString(16).padStart(2, '0')).join('');
  };

  $('#crm-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    try {
      await call('/api/admin/integrations', { method: 'PUT', body: {
        crm: { webhookUrl: f.webhookUrl.value.trim(), secret: f.secret.value.trim(), authHeaderName: f.authHeaderName.value.trim(), authHeaderValue: f.authHeaderValue.value },
        reminderMinutesBefore: integ.reminderMinutesBefore, requirePhone: f.requirePhone.checked } });
      $('#crm-err').classList.add('hidden'); toast('CRM settings saved'); loadIntegrations();
    } catch (err) { $('#crm-err').textContent = err.message; $('#crm-err').classList.remove('hidden'); }
  });

  $('#crm-test').onclick = async () => {
    const out = $('#crm-test-result');
    out.textContent = 'Sending…';
    try {
      const r = await call('/api/admin/crm/test', { method: 'POST' });
      out.textContent = r.status === 'delivered' ? `✅ Delivered (${r.response})` : `❌ ${r.error || 'Failed'} ${r.response ? '— ' + r.response : ''}`;
    } catch (err) { out.textContent = '❌ ' + err.message; }
    loadIntegrations();
  };

  function renderDeliveries() {
    const rows = integ.deliveries;
    $('#deliveries').innerHTML = rows.length ? rows.map((w) => `<tr>
      <td style="white-space:nowrap">${esc(new Date(w.createdAt).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' }))}</td>
      <td><code>${esc(w.event)}</code></td>
      <td>${esc(w.customer || '')}</td>
      <td><span class="pill ${w.status === 'delivered' ? 'confirmed' : w.status === 'failed' ? 'cancelled' : 'past'}">${esc(w.status)}</span>
        <br><span class="muted" style="font-size:12px">${w.attempts} attempt${w.attempts === 1 ? '' : 's'}</span></td>
      <td class="notes">${esc(w.lastResponse || w.lastError || '')}</td>
      <td>${w.status !== 'delivered' ? `<button class="btn ghost sm" data-retry="${w.id}">Retry now</button>` : ''}</td>
    </tr>`).join('') : '<tr><td colspan="6" class="muted" style="text-align:center;padding:20px">Nothing sent yet.</td></tr>';
  }
  $('#deliveries').addEventListener('click', async (e) => {
    const r = e.target.dataset.retry;
    if (!r) return;
    await call(`/api/admin/webhooks/${r}/retry`, { method: 'POST' });
    toast('Retrying…'); setTimeout(loadIntegrations, 1500);
  });

  function samplePayload() {
    return {
      event: 'booking.reminder', id: 'a1b2c3d4e5f60718', occurredAt: '2027-01-05T03:30:00.000Z',
      booking: {
        id: '9f8e7d6c5b4a3921', status: 'confirmed', start: '2027-01-05T04:30:00.000Z', end: '2027-01-05T05:00:00.000Z', durationMinutes: 30,
        customerTimezone: 'Asia/Dubai', businessTimezone: bizTz,
        startCustomerLocal: 'Tuesday, 5 January 2027 at 8:30 am GMT+4', startBusinessLocal: 'Tuesday, 5 January 2027 at 10:00 am IST',
        product: { id: 'p1', name: 'Gas ERP' },
        customer: { name: 'Ahmed Ali', email: 'ahmed@example.com', phone: '+971501234567', phoneDigits: '971501234567', company: 'Acme Gas', notes: 'Inventory module' },
        meetingUrl: 'https://meet.google.com/abc-defg-hij', meetingProvider: 'google_meet', calendarEventUrl: 'https://www.google.com/calendar/event?eid=…',
        manageUrl: location.origin + '/booking.html?t=…', icsUrl: location.origin + '/api/bookings/…/ics', addToGoogleCalendarUrl: 'https://calendar.google.com/calendar/render?…',
        createdAt: '2027-01-02T09:12:00.000Z', cancelledAt: null, cancelledBy: null, cancelReason: null,
      },
      company: { name: 'KG Soft Technologies' },
      reminder: { minutesBefore: 60 },
    };
  }

  const qp = new URLSearchParams(location.search);
  if (qp.get('google')) {
    history.replaceState(null, '', '/admin');
    setTimeout(() => {
      toast(qp.get('google') === 'connected' ? 'Google Calendar connected ✅' : `Google connection failed: ${qp.get('msg') || ''}`);
      document.querySelector('.tabs button[data-tab=integrations]')?.click();
    }, 300);
  }

  if (token) start(); else $('#login').classList.remove('hidden');
})();
