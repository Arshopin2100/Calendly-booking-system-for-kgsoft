(() => {
  let token = sessionStorage.getItem('adminToken');
  let bookings = [], products = [], settings = null, bizTz = 'UTC';
  const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

  const call = (url, opts = {}) => api(url, { ...opts, headers: { Authorization: `Bearer ${token}` } }).catch((e) => {
    if (e.status === 401) { logout(); }
    throw e;
  });
  function toast(msg) {
    const t = document.createElement('div'); t.className = 'toast'; t.textContent = msg;
    document.body.appendChild(t); setTimeout(() => t.remove(), 2200);
  }
  function logout() { token = null; sessionStorage.removeItem('adminToken'); $('#app').classList.add('hidden'); $('#login').classList.remove('hidden'); }

  // ---------- Login ----------
  $('#login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      token = (await api('/api/admin/login', { method: 'POST', body: { password: $('#pw').value } })).token;
      sessionStorage.setItem('adminToken', token);
      start();
    } catch (err) { $('#login-err').textContent = err.message; $('#login-err').classList.remove('hidden'); }
  });
  $('#logout').onclick = logout;

  async function start() {
    try { await Promise.all([loadBookings(), loadProducts(), loadSettings()]); }
    catch { return; }
    $('#login').classList.add('hidden'); $('#app').classList.remove('hidden');
  }

  // ---------- Tabs ----------
  document.querySelector('.tabs').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    document.querySelectorAll('.tabs button').forEach((x) => x.classList.toggle('on', x === b));
    for (const t of ['bookings', 'products', 'availability']) $('#tab-' + t).classList.toggle('hidden', t !== b.dataset.tab);
    if (b.dataset.tab === 'bookings') loadBookings();
  });

  // ---------- Bookings ----------
  async function loadBookings() {
    const data = await call('/api/admin/bookings');
    bookings = data.bookings; bizTz = data.timezone;
    $('#email-status').textContent = data.emailEnabled
      ? 'Email notifications are ON.'
      : 'Email notifications are OFF — set SMTP_HOST (and related settings) on the server to email customers automatically.';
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
        <td><span class="dot" style="background:${esc(color(b.productId))}"></span>${esc(b.productName)}</td>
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
    const c = e.target.closest('[data-cancel]'), d = e.target.closest('[data-delete]');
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
    f.durationMinutes.value = p?.durationMinutes || 30; f.color.value = p?.color || '#2563eb';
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

  if (token) start(); else $('#login').classList.remove('hidden');
})();
