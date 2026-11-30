'use strict';

const SUPABASE_URL = 'https://zeqmyqkhmxlnxcmbfxqo.supabase.co';
const SUPABASE_KEY = 'sb_publishable_Tpecc-hEop0M3vcc6Gn9-w_zpEGYeob';

const sb = supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: 'implicit' }
});

const APPS = [
  { key: 'deliveries', name: 'Deliveries', blurb: 'Who is dropping off, when, and where on site', ready: true },
  { key: 'pullplan', name: 'Pull Plan Mary', blurb: 'Three week look aheads and side schedules', ready: false },
  { key: 'checklist', name: 'Checklist Charlie', blurb: 'QC checklists by unit and trade', ready: false }
];
const APP_SHORT = { deliveries: 'Deliveries', pullplan: 'Pull Plan', checklist: 'Checklist' };

const S = {
  user: null,
  profile: null,
  jobs: [],
  access: [],
  jobId: safeGet('jobsite.job'),
  screen: null,
  channel: null,
  showPast: false,
  deliveries: [],
  requests: [],
  names: {},
  refreshTimer: null,
  pollTimer: null,
  pendingEmail: ''
};

/* ---------- small helpers ---------- */
function safeGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
function safeSet(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* ignore */ } }
const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => Array.from(el.querySelectorAll(sel));
const appEl = () => $('#app');
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function pad(n) { return String(n).padStart(2, '0'); }
function todayISO() { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
function addDaysISO(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(y, m - 1, d + n);
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}`;
}
function dayLabel(iso) {
  if (!iso) return '';
  const t = todayISO();
  if (iso === t) return 'Today';
  if (iso === addDaysISO(t, 1)) return window.innerWidth < 560 ? 'Tmrw' : 'Tomorrow';
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-US', { weekday: 'short' }) + ' ' + m + '/' + d;
}
function longDay(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
}
function timeLabel(t) {
  if (!t) return '';
  const [h, mi] = t.split(':').map(Number);
  const ap = h < 12 ? 'a' : 'p';
  const h12 = ((h + 11) % 12) + 1;
  return h12 + (mi ? ':' + pad(mi) : '') + ap;
}
function shortTime(t) { return t ? t.slice(0, 5) : ''; }

let toastTimer = null;
function toast(msg, bad) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'show' + (bad ? ' bad' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = ''; }, 3200);
}

const dlg = () => $('#dlg');
function openDialog(html) {
  const d = dlg();
  d.innerHTML = html;
  if (!d.open) d.showModal();
  const first = d.querySelector('input:not([type=checkbox]), select, textarea');
  if (first && window.matchMedia('(min-width: 700px)').matches) first.focus();
  return d;
}
function closeDialog() { const d = dlg(); if (d.open) d.close(); d.innerHTML = ''; }
document.addEventListener('click', e => {
  if (e.target === dlg()) {
    const r = dlg().getBoundingClientRect();
    const inside = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
    if (!inside) closeDialog();
  }
  if (e.target.closest('[data-close]')) closeDialog();
});

function roleFor(jobId, appKey) {
  if (S.profile && S.profile.is_admin) return 'edit';
  const a = S.access.find(x => x.job_id === jobId && x.app === appKey);
  return a ? a.role : null;
}
function currentJob() { return S.jobs.find(j => j.id === S.jobId) || null; }
function personName(id) {
  const p = S.names[id];
  if (!p) return 'Someone';
  return p.full_name ? p.full_name + (p.company ? ' (' + p.company + ')' : '') : (p.company || 'Someone');
}

/* ---------- start up and sign in ---------- */
async function start() {
  let linkError = '';
  if (location.hash.includes('error_description')) {
    const params = new URLSearchParams(location.hash.slice(1));
    linkError = params.get('error_description') || '';
  }
  const { data: { session } } = await sb.auth.getSession();
  if (location.hash) history.replaceState(null, '', location.pathname);
  if (session) await boot(session.user);
  else showSignIn(linkError ? 'That sign-in link has expired or was already used. Send yourself a new code below.' : '');

  sb.auth.onAuthStateChange((event, sess) => {
    setTimeout(async () => {
      if (event === 'SIGNED_IN' && sess && (!S.user || S.user.id !== sess.user.id)) await boot(sess.user);
      if (event === 'SIGNED_OUT') { S.user = null; S.profile = null; stopLive(); showSignIn(''); }
    }, 0);
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && S.screen === 'deliveries') refreshSoon();
  });
}

function showSignIn(msg) {
  S.screen = 'signin';
  appEl().innerHTML = `
    <div class="signin">
      <div class="board">
        <h1>Jobsite</h1>
        <p class="muted">Deliveries, pull plans, and QC checklists for the job.</p>
        <div id="step1">
          <div class="field">
            <label for="email">Your email</label>
            <input id="email" type="email" autocomplete="email" inputmode="email" value="${esc(S.pendingEmail)}">
          </div>
          <button class="btn blue" id="sendCode">Email me a sign-in code</button>
        </div>
        <div id="step2" hidden>
          <p>We sent a code to <b id="sentTo"></b>. Type it here, or tap the button in the email.</p>
          <div class="field">
            <label for="code">Code</label>
            <input id="code" inputmode="numeric" autocomplete="one-time-code" class="codebox" maxlength="10">
          </div>
          <div class="actions" style="justify-content:flex-start">
            <button class="btn blue" id="verify">Sign in</button>
            <button class="btn quiet" id="restart">Use a different email</button>
          </div>
        </div>
        <p class="err" id="err">${esc(msg)}</p>
      </div>
    </div>`;

  const err = $('#err');
  $('#sendCode').onclick = async () => {
    const email = $('#email').value.trim().toLowerCase();
    err.textContent = '';
    if (!email.includes('@')) { err.textContent = 'Enter your email address.'; return; }
    $('#sendCode').disabled = true;
    const { error } = await sb.auth.signInWithOtp({ email, options: { shouldCreateUser: false, emailRedirectTo: location.origin } });
    $('#sendCode').disabled = false;
    if (error) {
      const m = (error.message || '').toLowerCase();
      if (m.includes('signup') || m.includes('not allowed') || m.includes('not found')) {
        err.textContent = 'That email is not set up yet. Ask your admin to add you.';
      } else if (m.includes('rate') || m.includes('seconds')) {
        err.textContent = 'Please wait a minute before asking for another code.';
      } else {
        err.textContent = error.message;
      }
      return;
    }
    S.pendingEmail = email;
    $('#sentTo').textContent = email;
    $('#step1').hidden = true;
    $('#step2').hidden = false;
    $('#code').focus();
  };
  $('#email').addEventListener('keydown', e => { if (e.key === 'Enter') $('#sendCode').click(); });
  $('#verify').onclick = async () => {
    const token = $('#code').value.replace(/\D/g, '');
    err.textContent = '';
    if (token.length < 6) { err.textContent = 'Enter the code from the email.'; return; }
    $('#verify').disabled = true;
    const { error } = await sb.auth.verifyOtp({ email: S.pendingEmail, token, type: 'email' });
    $('#verify').disabled = false;
    if (error) err.textContent = 'That code did not work. Check it, or send a new one.';
  };
  $('#code').addEventListener('keydown', e => { if (e.key === 'Enter') $('#verify').click(); });
  $('#restart').onclick = () => { $('#step1').hidden = false; $('#step2').hidden = true; };
}

async function boot(user) {
  S.user = user;
  const { data: prof, error } = await sb.from('profiles').select('*').eq('id', user.id).maybeSingle();
  if (error || !prof) {
    appEl().innerHTML = `<div class="signin"><div class="board"><h2>Could not load your account</h2>
      <p>${esc(error ? error.message : 'No profile found.')}</p>
      <button class="btn" id="out">Sign out</button></div></div>`;
    $('#out').onclick = () => sb.auth.signOut();
    return;
  }
  S.profile = prof;
  if (!prof.full_name) { showProfileSetup(); return; }
  await loadAccess();
  showHome();
}

function showProfileSetup() {
  S.screen = 'profile';
  appEl().innerHTML = `
    <div class="signin"><div class="board">
      <h2>Welcome to Jobsite</h2>
      <p class="muted">Tell the team who you are.</p>
      <div class="field"><label for="pName">Your name</label><input id="pName" type="text" autocomplete="name" value="${esc(S.profile.full_name || '')}"></div>
      <div class="field"><label for="pCo">Company</label><input id="pCo" type="text" autocomplete="organization" value="${esc(S.profile.company || '')}"></div>
      <button class="btn blue" id="pSave">Save and continue</button>
      <p class="err" id="err"></p>
    </div></div>`;
  $('#pSave').onclick = async () => {
    const full_name = $('#pName').value.trim();
    const company = $('#pCo').value.trim();
    if (!full_name) { $('#err').textContent = 'Enter your name.'; return; }
    const { data, error } = await sb.from('profiles').update({ full_name, company: company || null }).eq('id', S.user.id).select().single();
    if (error) { $('#err').textContent = error.message; return; }
    S.profile = data;
    await loadAccess();
    showHome();
  };
}

async function loadAccess() {
  const { data: jobs } = await sb.from('jobs').select('*').order('name');
  S.jobs = (jobs || []).filter(j => j.active || S.profile.is_admin);
  if (S.profile.is_admin) {
    S.access = [];
  } else {
    const { data } = await sb.from('job_access').select('job_id,app,role').eq('user_id', S.user.id);
    S.access = data || [];
  }
  if (!S.jobs.find(j => j.id === S.jobId)) S.jobId = S.jobs.length ? S.jobs[0].id : null;
}

/* ---------- home ---------- */
function headerHTML(left) {
  return `<header class="top">
    ${left || '<h1>Jobsite</h1>'}
    <div class="links">
      ${S.profile.is_admin && S.screen !== 'admin' ? '<button class="btn small" id="goAdmin">People and jobs</button>' : ''}
      <button class="btn small quiet" id="signOut">Sign out</button>
    </div>
  </header>`;
}
function wireHeader() {
  const a = $('#goAdmin');
  if (a) a.onclick = () => showAdmin();
  $('#signOut').onclick = () => sb.auth.signOut();
  const b = $('#goHome');
  if (b) b.onclick = () => showHome();
}

function showHome() {
  stopLive();
  S.screen = 'home';
  if (!currentJob() && S.jobs.length) {
    const firstOpen = S.jobs.find(j => j.active) || S.jobs[0];
    S.jobId = firstOpen.id;
    safeSet('jobsite.job', S.jobId);
  }
  const job = currentJob();
  let body;
  if (!S.jobs.length) {
    body = `<div class="board"><div class="empty"><span class="marker">No jobs yet</span>
      ${S.profile.is_admin ? 'Add your first job under People and jobs.' : 'You have not been added to a job yet. Ask your admin to add you.'}</div></div>`;
  } else {
    const tiles = APPS.map(a => {
      const role = roleFor(job.id, a.key);
      if (!role && !S.profile.is_admin) return '';
      if (!a.ready) return `<button class="tile" disabled><span class="name">${esc(a.name)}</span><span class="blurb">${esc(a.blurb)}</span><span class="role">Coming soon</span></button>`;
      const roleText = role === 'edit' ? 'You can edit' : (a.key === 'deliveries' ? 'View and request a time' : 'View only');
      return `<button class="tile" data-app="${a.key}"><span class="name">${esc(a.name)}</span><span class="blurb">${esc(a.blurb)}</span><span class="role">${roleText}</span></button>`;
    }).join('');
    body = `<div class="board">
      <div class="jobpick">
        <label for="jobSel">Job</label>
        <select id="jobSel">${S.jobs.map(j => `<option value="${j.id}" ${j.id === S.jobId ? 'selected' : ''}>${esc(j.name)}${j.active ? '' : ' (closed)'}</option>`).join('')}</select>
      </div>
      <p class="addr" style="margin-top:6px">${esc(job.address)}</p>
      <div class="tiles">${tiles || '<p class="muted">Nothing on this job is shared with you yet.</p>'}</div>
    </div>`;
  }
  appEl().innerHTML = headerHTML() + body;
  wireHeader();
  const sel = $('#jobSel');
  if (sel) sel.onchange = () => { S.jobId = sel.value; safeSet('jobsite.job', S.jobId); showHome(); };
  $$('.tile[data-app]').forEach(t => t.onclick = () => {
    safeSet('jobsite.job', S.jobId);
    if (t.dataset.app === 'deliveries') showDeliveries();
  });
}

/* ---------- deliveries ---------- */
async function showDeliveries() {
  S.screen = 'deliveries';
  const job = currentJob();
  const role = roleFor(job.id, 'deliveries');
  if (!role) { showHome(); return; }
  appEl().innerHTML = headerHTML('<button class="back" id="goHome">&lsaquo; Jobs</button>') + `
    <div class="board">
      <h2>Deliveries</h2>
      <p class="addr">${esc(job.name)}<br>${esc(job.address)}</p>
      <div id="banner"></div>
      <div class="toggles">
        <label class="check"><input type="checkbox" id="showPast" ${S.showPast ? 'checked' : ''}> Show past deliveries</label>
      </div>
      <div class="cols" aria-hidden="true"><span>Sub</span><span>Day</span><span>Time</span><span>Location</span></div>
      <div id="board"><p class="empty">Loading</p></div>
    </div>
    <div class="tray">
      ${role === 'edit' ? '<button class="btn blue" id="addDel">Add delivery</button>' : ''}
      <button class="btn ${role === 'edit' ? '' : 'blue'}" id="reqTime">Request a time</button>
    </div>`;
  wireHeader();
  $('#showPast').onchange = e => { S.showPast = e.target.checked; refreshNow(); };
  if ($('#addDel')) $('#addDel').onclick = () => deliveryDialog(null);
  $('#reqTime').onclick = () => requestDialog();
  await refreshNow();
  startLive();
}

async function loadDeliveries() {
  const t = todayISO();
  const from = S.showPast ? addDaysISO(t, -60) : t;
  const [d, r] = await Promise.all([
    sb.from('deliveries').select('*').eq('job_id', S.jobId).gte('delivery_date', from)
      .order('delivery_date').order('delivery_time', { nullsFirst: false }),
    sb.from('delivery_requests').select('*').eq('job_id', S.jobId).in('status', ['pending', 'denied'])
      .gte('delivery_date', from).order('created_at')
  ]);
  if (d.error) { toast('Could not load deliveries: ' + d.error.message, true); return; }
  S.deliveries = d.data || [];
  S.requests = (r.data || []).filter(x => x.status === 'pending' || x.requested_by === S.user.id);
  const ids = [...new Set(S.requests.map(x => x.requested_by))].filter(id => !S.names[id]);
  if (ids.length) {
    const { data } = await sb.from('profiles').select('id,full_name,company').in('id', ids);
    (data || []).forEach(p => { S.names[p.id] = p; });
  }
}

async function refreshNow() {
  await loadDeliveries();
  if (S.screen === 'deliveries') renderBoard();
}
function refreshSoon() {
  clearTimeout(S.refreshTimer);
  S.refreshTimer = setTimeout(refreshNow, 300);
}

function renderBoard() {
  const role = roleFor(S.jobId, 'deliveries');
  const t = todayISO();
  const items = [
    ...S.deliveries.map(x => ({ kind: 'd', x })),
    ...S.requests.map(x => ({ kind: 'r', x }))
  ].sort((a, b) => {
    if (a.x.delivery_date !== b.x.delivery_date) return a.x.delivery_date < b.x.delivery_date ? -1 : 1;
    const at = a.x.delivery_time || '99', bt = b.x.delivery_time || '99';
    if (at !== bt) return at < bt ? -1 : 1;
    return a.kind === b.kind ? 0 : (a.kind === 'd' ? -1 : 1);
  });

  const pending = S.requests.filter(x => x.status === 'pending');
  const banner = $('#banner');
  if (role === 'edit' && pending.length) {
    banner.innerHTML = `<div class="banner">${pending.length} time request${pending.length > 1 ? 's' : ''} waiting. Tap an orange row to accept or deny.</div>`;
  } else banner.innerHTML = '';

  const board = $('#board');
  if (!items.length) {
    board.innerHTML = `<div class="empty"><span class="marker">Board is clear</span>${role === 'edit' ? 'Add a delivery from the button below.' : 'Nothing scheduled yet. Use Request a time below.'}</div>`;
    return;
  }
  let lastDate = null;
  board.innerHTML = items.map(({ kind, x }) => {
    const cls = ['row'];
    if (lastDate !== null && x.delivery_date !== lastDate) cls.push('newday');
    lastDate = x.delivery_date;
    if (x.delivery_date === t) cls.push('today');
    let tag = '';
    if (kind === 'd' && x.status === 'delivered') cls.push('done');
    if (kind === 'r') {
      cls.push(x.status === 'pending' ? 'pending' : 'denied');
      tag = `<span class="tag">${x.status === 'pending' ? 'Pending' : 'Denied'}</span>`;
    }
    return `<button class="${cls.join(' ')}" data-kind="${kind}" data-id="${x.id}">
      <span class="c sub">${esc(x.sub)}${tag}</span>
      <span class="c day">${esc(dayLabel(x.delivery_date))}</span>
      <span class="c time">${esc(timeLabel(x.delivery_time))}</span>
      <span class="c loc">${esc(x.location || '')}</span>
    </button>`;
  }).join('');
  $$('.row', board).forEach(b => b.onclick = () => {
    if (b.dataset.kind === 'd') {
      const item = S.deliveries.find(d => d.id === b.dataset.id);
      if (role === 'edit') deliveryDialog(item); else deliveryDetail(item);
    } else {
      requestDetail(S.requests.find(r => r.id === b.dataset.id));
    }
  });
}

function datalists() {
  const subs = [...new Set(S.deliveries.map(d => d.sub).filter(Boolean))].sort();
  const locs = [...new Set(S.deliveries.map(d => d.location).filter(Boolean))].sort();
  return `<datalist id="subList">${subs.map(s => `<option value="${esc(s)}">`).join('')}</datalist>
    <datalist id="locList">${locs.map(s => `<option value="${esc(s)}">`).join('')}</datalist>`;
}

function deliveryFields(x, opts) {
  return `
    <div class="field"><label for="fSub">Sub</label><input id="fSub" type="text" list="subList" value="${esc(x.sub || '')}"></div>
    <div class="row2">
      <div class="field"><label for="fDate">Day</label><input id="fDate" type="date" value="${esc(x.delivery_date || '')}"></div>
      <div class="field"><label for="fTime">Time${opts.timeRequired ? '' : ' (optional)'}</label><input id="fTime" type="time" step="900" value="${esc(shortTime(x.delivery_time))}"></div>
    </div>
    <div id="bookedBox"></div>
    <div class="field"><label for="fLoc">Location on site</label><input id="fLoc" type="text" list="locList" placeholder="Where it gets unloaded" value="${esc(x.location || '')}"></div>
    <div class="field"><label for="fNotes">Notes (optional)</label><textarea id="fNotes" placeholder="What is coming, truck size, forklift needed">${esc(x.notes || '')}</textarea></div>
    ${datalists()}`;
}

function readFields(timeRequired) {
  const v = {
    sub: $('#fSub').value.trim(),
    delivery_date: $('#fDate').value,
    delivery_time: $('#fTime').value || null,
    location: $('#fLoc').value.trim() || null,
    notes: $('#fNotes').value.trim() || null
  };
  if (!v.sub) return { error: 'Enter the sub.' };
  if (!v.delivery_date) return { error: 'Pick a day.' };
  if (timeRequired && !v.delivery_time) return { error: 'Pick a time.' };
  return { v };
}

function showBooked(excludeId) {
  const box = $('#bookedBox');
  if (!box) return;
  const date = $('#fDate').value;
  if (!date) { box.innerHTML = ''; return; }
  const same = S.deliveries.filter(d => d.delivery_date === date && d.id !== excludeId && d.status !== 'cancelled')
    .sort((a, b) => (a.delivery_time || '99') < (b.delivery_time || '99') ? -1 : 1);
  box.innerHTML = same.length
    ? `<div class="booked">Already booked ${esc(dayLabel(date).toLowerCase() === 'today' ? 'today' : 'that day')}:<ul>${same.map(d =>
        `<li>${esc(timeLabel(d.delivery_time) || 'No time')} ${esc(d.sub)}${d.location ? ', ' + esc(d.location) : ''}</li>`).join('')}</ul></div>`
    : `<div class="booked">Nothing else booked that day yet.</div>`;
}

function deliveryDialog(item) {
  const x = item || { delivery_date: todayISO() };
  openDialog(`
    <h2>${item ? 'Edit delivery' : 'Add delivery'}</h2>
    ${deliveryFields(x, { timeRequired: false })}
    ${item ? `<label class="check"><input type="checkbox" id="fDone" ${x.status === 'delivered' ? 'checked' : ''}> Delivered</label>` : ''}
    <p class="err" id="dErr"></p>
    <div class="actions">
      ${item ? '<button class="btn red left" id="dDel">Delete</button>' : ''}
      <button class="btn" data-close>Cancel</button>
      <button class="btn blue" id="dSave">Save</button>
    </div>`);
  showBooked(item && item.id);
  $('#fDate').onchange = () => showBooked(item && item.id);
  $('#dSave').onclick = async () => {
    const r = readFields(false);
    if (r.error) { $('#dErr').textContent = r.error; return; }
    $('#dSave').disabled = true;
    let res;
    if (item) {
      r.v.status = $('#fDone').checked ? 'delivered' : 'scheduled';
      res = await sb.from('deliveries').update(r.v).eq('id', item.id);
    } else {
      res = await sb.from('deliveries').insert({ ...r.v, job_id: S.jobId });
    }
    $('#dSave').disabled = false;
    if (res.error) { $('#dErr').textContent = res.error.message; return; }
    closeDialog();
    toast(item ? 'Delivery saved' : 'Delivery added');
    refreshNow();
  };
  if (item) $('#dDel').onclick = async () => {
    if (!confirm('Delete this delivery from the board?')) return;
    const { error } = await sb.from('deliveries').delete().eq('id', item.id);
    if (error) { $('#dErr').textContent = error.message; return; }
    closeDialog();
    toast('Delivery deleted');
    refreshNow();
  };
}

function deliveryDetail(x) {
  openDialog(`
    <h2>${esc(x.sub)}</h2>
    <p class="detail"><b>Day</b> ${esc(longDay(x.delivery_date))}</p>
    <p class="detail"><b>Time</b> ${esc(timeLabel(x.delivery_time) || 'Not set')}</p>
    <p class="detail"><b>Location</b> ${esc(x.location || 'Not set')}</p>
    ${x.notes ? `<p class="detail"><b>Notes</b> ${esc(x.notes)}</p>` : ''}
    ${x.status === 'delivered' ? '<p class="detail"><b>Status</b> Delivered</p>' : ''}
    <div class="actions"><button class="btn" data-close>Close</button></div>`);
}

function requestDialog() {
  const x = { sub: S.profile.company || S.profile.full_name || '', delivery_date: addDaysISO(todayISO(), 1) };
  openDialog(`
    <h2>Request a time</h2>
    <p class="muted small" style="margin-top:-6px">The team will accept or deny it. You will see the answer here.</p>
    ${deliveryFields(x, { timeRequired: true })}
    <p class="err" id="dErr"></p>
    <div class="actions">
      <button class="btn" data-close>Cancel</button>
      <button class="btn blue" id="rSend">Send request</button>
    </div>`);
  showBooked(null);
  $('#fDate').onchange = () => showBooked(null);
  $('#rSend').onclick = async () => {
    const r = readFields(true);
    if (r.error) { $('#dErr').textContent = r.error; return; }
    if (r.v.delivery_date < todayISO()) { $('#dErr').textContent = 'Pick today or a later day.'; return; }
    $('#rSend').disabled = true;
    const { error } = await sb.from('delivery_requests').insert({ ...r.v, job_id: S.jobId, requested_by: S.user.id });
    $('#rSend').disabled = false;
    if (error) { $('#dErr').textContent = error.message; return; }
    closeDialog();
    toast('Request sent');
    refreshNow();
  };
}

function requestDetail(x) {
  const role = roleFor(S.jobId, 'deliveries');
  const mine = x.requested_by === S.user.id;
  const canDecide = role === 'edit' && x.status === 'pending';
  openDialog(`
    <h2>${x.status === 'pending' ? 'Time request' : 'Request denied'}</h2>
    <p class="detail"><b>Sub</b> ${esc(x.sub)}</p>
    <p class="detail"><b>Day</b> ${esc(longDay(x.delivery_date))}</p>
    <p class="detail"><b>Time</b> ${esc(timeLabel(x.delivery_time))}</p>
    <p class="detail"><b>Location</b> ${esc(x.location || 'Not set')}</p>
    ${x.notes ? `<p class="detail"><b>Notes</b> ${esc(x.notes)}</p>` : ''}
    <p class="detail"><b>Asked by</b> ${esc(mine ? 'You' : personName(x.requested_by))}</p>
    ${x.status === 'denied' && x.decision_note ? `<p class="detail"><b>Reason</b> ${esc(x.decision_note)}</p>` : ''}
    ${canDecide ? `<div id="bookedBox"></div>
      <div class="field"><label for="dNote">Note to the sub (optional)</label><input id="dNote" type="text" placeholder="Example: try 9am instead"></div>` : ''}
    <p class="err" id="dErr"></p>
    <div class="actions">
      ${mine && x.status === 'pending' ? '<button class="btn red left" id="rCancel">Cancel request</button>' : ''}
      <button class="btn" data-close>Close</button>
      ${canDecide ? '<button class="btn red" id="rDeny">Deny</button><button class="btn green" id="rAccept">Accept</button>' : ''}
    </div>`);
  if (canDecide) {
    const same = S.deliveries.filter(d => d.delivery_date === x.delivery_date && d.status !== 'cancelled');
    $('#bookedBox').innerHTML = same.length
      ? `<div class="booked">Already booked that day:<ul>${same.map(d => `<li>${esc(timeLabel(d.delivery_time) || 'No time')} ${esc(d.sub)}${d.location ? ', ' + esc(d.location) : ''}</li>`).join('')}</ul></div>`
      : `<div class="booked">Nothing else booked that day.</div>`;
    const decide = async accept => {
      $('#rAccept').disabled = true; $('#rDeny').disabled = true;
      const note = $('#dNote').value.trim() || null;
      const { data, error } = await sb.rpc('decide_delivery_request', { p_request: x.id, p_accept: accept, p_note: note });
      if (error) { $('#dErr').textContent = error.message; $('#rAccept').disabled = false; $('#rDeny').disabled = false; return; }
      closeDialog();
      if (data === 'accepted' && accept) toast('Accepted and added to the board');
      else if (data === 'denied' && !accept) toast('Request denied');
      else toast('Someone already answered this one');
      refreshNow();
    };
    $('#rAccept').onclick = () => decide(true);
    $('#rDeny').onclick = () => decide(false);
  }
  if (mine && x.status === 'pending') $('#rCancel').onclick = async () => {
    const { error } = await sb.from('delivery_requests').update({ status: 'cancelled' }).eq('id', x.id);
    if (error) { $('#dErr').textContent = error.message; return; }
    closeDialog();
    toast('Request cancelled');
    refreshNow();
  };
}

/* ---------- live updates ---------- */
function startLive() {
  stopLive();
  const id = S.jobId;
  S.channel = sb.channel('job-' + id)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'deliveries', filter: 'job_id=eq.' + id }, refreshSoon)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'delivery_requests', filter: 'job_id=eq.' + id }, refreshSoon)
    .subscribe();
  S.pollTimer = setInterval(() => { if (document.visibilityState === 'visible') refreshNow(); }, 60000);
}
function stopLive() {
  if (S.channel) { sb.removeChannel(S.channel); S.channel = null; }
  clearInterval(S.pollTimer);
  S.pollTimer = null;
}

/* ---------- admin: people and jobs ---------- */
const A = { people: [], access: [], jobId: null };

async function showAdmin() {
  stopLive();
  S.screen = 'admin';
  if (!S.profile.is_admin) { showHome(); return; }
  appEl().innerHTML = headerHTML('<button class="back" id="goHome">&lsaquo; Jobs</button>') + '<div id="adminBody"><p class="loading">Loading</p></div>';
  wireHeader();
  await loadAdmin();
  renderAdmin();
}

async function loadAdmin() {
  const [jobs, people, access] = await Promise.all([
    sb.from('jobs').select('*').order('name'),
    sb.from('profiles').select('*').order('full_name', { nullsFirst: false }),
    sb.from('job_access').select('*')
  ]);
  S.jobs = jobs.data || [];
  A.people = people.data || [];
  A.access = access.data || [];
  A.people.forEach(p => { S.names[p.id] = p; });
  if (!S.jobs.find(j => j.id === A.jobId)) A.jobId = S.jobId && S.jobs.find(j => j.id === S.jobId) ? S.jobId : (S.jobs[0] ? S.jobs[0].id : null);
}

function renderAdmin() {
  const job = S.jobs.find(j => j.id === A.jobId);
  const jobsHTML = `
    <div class="board">
      <h2>Jobs</h2>
      <ul class="list">
        ${S.jobs.map(j => `<li>
          <div class="grow"><b>${esc(j.name)}</b> ${j.active ? '' : '<span class="pill off">Closed</span>'}<br><span class="email">${esc(j.address)}</span></div>
          <button class="btn small" data-editjob="${j.id}">Edit</button>
        </li>`).join('') || '<li class="muted">No jobs yet. Add one below.</li>'}
      </ul>
      <h3>Add a job</h3>
      <div class="inline-form two">
        <div class="field"><label for="jName">Job name</label><input id="jName" type="text" placeholder="Example: Amador Station"></div>
        <div class="field"><label for="jAddr">Main address</label><input id="jAddr" type="text"></div>
        <button class="btn blue" id="jAdd">Add job</button>
      </div>
    </div>`;

  const peopleHTML = `
    <div class="board">
      <h2>People</h2>
      <h3 style="margin-top:6px">Invite someone</h3>
      <div class="inline-form three">
        <div class="field"><label for="iEmail">Email</label><input id="iEmail" type="email" inputmode="email"></div>
        <div class="field"><label for="iName">Name</label><input id="iName" type="text"></div>
        <div class="field"><label for="iCo">Company</label><input id="iCo" type="text"></div>
        <button class="btn blue" id="iSend">Send invite</button>
      </div>
      <p class="muted small">They get an email with a sign-in button and code. Then set what they can see below.</p>
      ${S.jobs.length ? `
      <h3>Who can see what</h3>
      <div class="field"><label for="aJob">Job</label>
        <select id="aJob">${S.jobs.map(j => `<option value="${j.id}" ${j.id === A.jobId ? 'selected' : ''}>${esc(j.name)}</option>`).join('')}</select>
      </div>
      <p class="addr">${job ? esc(job.address) : ''}</p>
      <ul class="list">${A.people.map(p => personRow(p)).join('')}</ul>` : '<p class="muted">Add a job first, then you can give people access to it.</p>'}
    </div>`;

  $('#adminBody').innerHTML = jobsHTML + peopleHTML;

  $('#jAdd').onclick = async () => {
    const name = $('#jName').value.trim(), address = $('#jAddr').value.trim();
    if (!name || !address) { toast('Enter a job name and address', true); return; }
    const { data, error } = await sb.from('jobs').insert({ name, address }).select().single();
    if (error) { toast(error.message, true); return; }
    A.jobId = data.id;
    toast('Job added');
    await loadAdmin(); renderAdmin();
  };
  $$('[data-editjob]').forEach(b => b.onclick = () => editJobDialog(S.jobs.find(j => j.id === b.dataset.editjob)));
  $('#iSend').onclick = invitePerson;
  const aJob = $('#aJob');
  if (aJob) aJob.onchange = () => { A.jobId = aJob.value; renderAdmin(); };
  $$('select[data-acc]').forEach(sel => sel.onchange = () => setAccess(sel.dataset.user, sel.dataset.acc, sel.value));
  $$('[data-admin]').forEach(cb => cb.onchange = () => setAdmin(cb.dataset.admin, cb.checked, cb));
  $$('[data-resend]').forEach(b => b.onclick = () => resendInvite(b.dataset.resend));
  $$('[data-editperson]').forEach(b => b.onclick = () => editPersonDialog(A.people.find(p => p.id === b.dataset.editperson)));
}

function personRow(p) {
  const self = p.id === S.user.id;
  const title = p.full_name ? esc(p.full_name) : '<span class="muted">No name yet</span>';
  let accessHTML;
  if (p.is_admin) {
    accessHTML = '<div class="access"><span class="pill">Admin: sees and edits everything</span></div>';
  } else {
    accessHTML = `<div class="access">${['deliveries', 'pullplan', 'checklist'].map(app => {
      const a = A.access.find(x => x.user_id === p.id && x.job_id === A.jobId && x.app === app);
      const v = a ? a.role : '';
      return `<div><label for="acc-${p.id}-${app}">${APP_SHORT[app]}</label>
        <select id="acc-${p.id}-${app}" data-user="${p.id}" data-acc="${app}">
          <option value="" ${v === '' ? 'selected' : ''}>No access</option>
          <option value="view" ${v === 'view' ? 'selected' : ''}>${app === 'deliveries' ? 'View and request' : 'View'}</option>
          <option value="edit" ${v === 'edit' ? 'selected' : ''}>Edit</option>
        </select></div>`;
    }).join('')}</div>`;
  }
  return `<li>
    <div class="grow"><b>${title}</b>${p.company ? ', ' + esc(p.company) : ''}<br><span class="email">${esc(p.email)}</span></div>
    <button class="btn small" data-editperson="${p.id}">Edit</button>
    ${self ? '' : `<button class="btn small quiet" data-resend="${esc(p.email)}">Resend invite</button>
      <label class="check"><input type="checkbox" data-admin="${p.id}" ${p.is_admin ? 'checked' : ''}> Admin</label>`}
    ${accessHTML}
  </li>`;
}

async function setAccess(userId, app, role) {
  let res;
  if (!role) {
    res = await sb.from('job_access').delete().match({ job_id: A.jobId, user_id: userId, app });
  } else {
    res = await sb.from('job_access').upsert({ job_id: A.jobId, user_id: userId, app, role }, { onConflict: 'job_id,user_id,app' });
  }
  if (res.error) { toast(res.error.message, true); await loadAdmin(); renderAdmin(); return; }
  A.access = A.access.filter(x => !(x.user_id === userId && x.job_id === A.jobId && x.app === app));
  if (role) A.access.push({ job_id: A.jobId, user_id: userId, app, role });
  toast('Access saved');
}

async function setAdmin(userId, on, cb) {
  if (on && !confirm('Make this person an admin? Admins can see and change everything, including who has access.')) { cb.checked = false; return; }
  const { error } = await sb.from('profiles').update({ is_admin: on }).eq('id', userId);
  if (error) { toast(error.message, true); cb.checked = !on; return; }
  toast(on ? 'Now an admin' : 'No longer an admin');
  await loadAdmin(); renderAdmin();
}

async function invitePerson() {
  const email = $('#iEmail').value.trim().toLowerCase();
  const full_name = $('#iName').value.trim();
  const company = $('#iCo').value.trim();
  if (!email.includes('@')) { toast('Enter their email', true); return; }
  $('#iSend').disabled = true;
  const { error } = await sb.auth.signInWithOtp({ email, options: { shouldCreateUser: true, emailRedirectTo: location.origin } });
  if (error) {
    $('#iSend').disabled = false;
    const m = (error.message || '').toLowerCase();
    toast(m.includes('rate') || m.includes('seconds') ? 'Wait a minute, then try again' : error.message, true);
    return;
  }
  let prof = null;
  for (let i = 0; i < 6 && !prof; i++) {
    const { data } = await sb.from('profiles').select('*').eq('email', email).maybeSingle();
    prof = data;
    if (!prof) await new Promise(r => setTimeout(r, 500));
  }
  if (prof && (full_name || company)) {
    const upd = {};
    if (full_name && !prof.full_name) upd.full_name = full_name;
    if (company && !prof.company) upd.company = company;
    if (Object.keys(upd).length) await sb.from('profiles').update(upd).eq('id', prof.id);
  }
  $('#iSend').disabled = false;
  toast('Invite sent to ' + email);
  await loadAdmin(); renderAdmin();
}

async function resendInvite(email) {
  const { error } = await sb.auth.signInWithOtp({ email, options: { shouldCreateUser: false, emailRedirectTo: location.origin } });
  if (error) {
    const m = (error.message || '').toLowerCase();
    toast(m.includes('rate') || m.includes('seconds') ? 'Wait a minute, then try again' : error.message, true);
    return;
  }
  toast('Sign-in email sent to ' + email);
}

function editJobDialog(j) {
  openDialog(`
    <h2>Edit job</h2>
    <div class="field"><label for="ejName">Job name</label><input id="ejName" type="text" value="${esc(j.name)}"></div>
    <div class="field"><label for="ejAddr">Main address</label><input id="ejAddr" type="text" value="${esc(j.address)}"></div>
    <label class="check"><input type="checkbox" id="ejActive" ${j.active ? 'checked' : ''}> Job is open (uncheck to close it and hide it from everyone but admins)</label>
    <p class="err" id="dErr"></p>
    <div class="actions"><button class="btn" data-close>Cancel</button><button class="btn blue" id="ejSave">Save</button></div>`);
  $('#ejSave').onclick = async () => {
    const name = $('#ejName').value.trim(), address = $('#ejAddr').value.trim();
    if (!name || !address) { $('#dErr').textContent = 'Enter a name and address.'; return; }
    const { error } = await sb.from('jobs').update({ name, address, active: $('#ejActive').checked }).eq('id', j.id);
    if (error) { $('#dErr').textContent = error.message; return; }
    closeDialog(); toast('Job saved');
    await loadAdmin(); renderAdmin();
  };
}

function editPersonDialog(p) {
  openDialog(`
    <h2>Edit person</h2>
    <p class="muted">${esc(p.email)}</p>
    <div class="field"><label for="epName">Name</label><input id="epName" type="text" value="${esc(p.full_name || '')}"></div>
    <div class="field"><label for="epCo">Company</label><input id="epCo" type="text" value="${esc(p.company || '')}"></div>
    <p class="err" id="dErr"></p>
    <div class="actions"><button class="btn" data-close>Cancel</button><button class="btn blue" id="epSave">Save</button></div>`);
  $('#epSave').onclick = async () => {
    const { error } = await sb.from('profiles').update({ full_name: $('#epName').value.trim() || null, company: $('#epCo').value.trim() || null }).eq('id', p.id);
    if (error) { $('#dErr').textContent = error.message; return; }
    if (p.id === S.user.id) { S.profile.full_name = $('#epName').value.trim(); S.profile.company = $('#epCo').value.trim(); }
    closeDialog(); toast('Saved');
    await loadAdmin(); renderAdmin();
  };
}

/* ---------- go ---------- */
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => { navigator.serviceWorker.register('sw.js').catch(() => {}); });
}
start();
