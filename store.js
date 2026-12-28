/* Login and storage for Media Naranja. It gives the page the same small set of tools it had inside Claude,
   but keeps everything in your own Supabase project, where only the two of you can read it. */
(() => {
  const $ = i => document.getElementById(i), cfg = window.MEDIA || {};
  let sb, me, pair = [], start, docs = new Map, subs = [], pending = new Map, loaded = false, live = false, last = 0, started = false;
  const ready = new Promise(r => start = r);
  const say = (t, ok) => { $('lgMsg').textContent = t; $('lgMsg').className = ok ? 'ok' : ''; };
  const clean = v => String(v || '').trim();
  const show = on => { $('login').hidden = !on; document.documentElement.classList.toggle('locked', on); };

  /* ---------- documents ---------- */
  const key = (c, id) => c + '\u0000' + id, freeze = o => { if (o && typeof o === 'object') { Object.values(o).forEach(freeze); Object.freeze(o); } return o; };
  const copy = o => JSON.parse(JSON.stringify(o));
  const merge = (a, b) => { const o = { ...a }; for (const k in b) o[k] = b[k] && typeof b[k] === 'object' && !Array.isArray(b[k]) && o[k] && typeof o[k] === 'object' && !Array.isArray(o[k]) ? merge(o[k], b[k]) : b[k]; return o; };
  const put = (c, id, data) => docs.set(key(c, id), { c, id, data: freeze(copy(data)) });
  const snap = d => ({ id: d.id, exists: true, data: () => d.data, metadata: { fromCache: !loaded, hasPendingWrites: false } });
  const list = s => {
    let a = [...docs.values()].filter(d => d.c === s.c);
    if (s.by) a.sort((x, y) => { const p = x.data[s.by], q = y.data[s.by]; return (p === q ? 0 : p == null ? 1 : q == null ? -1 : p < q ? -1 : 1) * (s.dir === 'desc' ? -1 : 1); });
    else a.sort((x, y) => x.id < y.id ? -1 : 1);
    return s.n ? a.slice(0, s.n) : a;
  };
  const tell = s => { const a = list(s).map(snap); s.fn({ docs: a, size: a.length, empty: !a.length, metadata: { fromCache: !loaded, hasPendingWrites: false } }); };
  const fire = c => { if (loaded) subs.filter(s => !c || s.c === c).forEach(tell); };
  const code = e => ({ code: e?.code === '42501' || e?.code === 'P0002' || e?.code === '23514' ? 'invalid_argument' : 'unavailable', message: e?.message || '' });

  async function load() {
    const got = new Map, size = 1000;
    for (let i = 0; ; i += size) {
      const { data, error } = await sb.from('docs').select('c,id,data').order('c').order('id').range(i, i + size - 1);
      if (error) throw code(error);
      data.forEach(d => got.set(key(d.c, d.id), d));
      if (data.length < size) break;
    }
    const touched = new Set;
    for (const [k, d] of docs) if (!got.has(k) && !pending.has(k)) { docs.delete(k); touched.add(d.c); }
    for (const [k, d] of got) { if (pending.has(k)) continue; const o = docs.get(k); if (!o || JSON.stringify(o.data) !== JSON.stringify(d.data)) { put(d.c, d.id, d.data); touched.add(d.c); } }
    const first = !loaded; loaded = true; last = Date.now();
    if (first) fire(); else touched.forEach(fire);
  }
  // Shows your change at once, sends it, and puts things back if sending fails.
  async function write(c, id, next, send, patch) {
    const k = key(c, id), old = docs.get(k);
    pending.set(k, (pending.get(k) || 0) + 1);
    if (next) put(c, id, next); else docs.delete(k);
    fire(c);
    let error;
    try { ({ error } = await send()); } catch (e) { error = e; }
    const n = pending.get(k) - 1; n ? pending.set(k, n) : pending.delete(k);
    if (error) { if (old) docs.set(k, old); else docs.delete(k); fire(c); throw code(error); }
    if (next) try { news(c, id, old?.data, next, patch); } catch { /* a notification may never get in the way of saving */ }
  }
  const ref = (c, id) => ({
    id, path: c + '/' + id,
    async get() { const d = docs.get(key(c, id)); return d ? snap(d) : { id, exists: false, data: () => undefined, metadata: { fromCache: !loaded, hasPendingWrites: false } }; },
    set: data => write(c, id, data, () => sb.from('docs').upsert({ c, id, data, at: new Date().toISOString() }, { onConflict: 'c,id' })),
    update: data => { const d = docs.get(key(c, id)); return d ? write(c, id, merge(d.data, data), () => sb.rpc('merge_doc', { p_c: c, p_id: id, p_data: data }), data) : Promise.reject({ code: 'invalid_argument', message: 'missing' }); },
    delete: () => write(c, id, null, () => sb.from('docs').delete().eq('c', c).eq('id', id))
  });
  const fresh = () => (crypto.randomUUID?.() || Date.now().toString(36) + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2)).replace(/-/g, '');
  const query = q => ({
    orderBy: (by, dir) => query({ ...q, by, dir }), limit: n => query({ ...q, n }),
    async get() { const a = list(q).map(snap); return { docs: a, size: a.length, empty: !a.length }; },
    onSnapshot(fn) { const s = { ...q, fn }; subs.push(s); if (loaded) setTimeout(() => subs.includes(s) && tell(s)); return () => { subs = subs.filter(x => x !== s); }; }
  });
  const db = {
    collection: c => ({ ...query({ c }), path: c, doc: id => ref(c, id || fresh()), async add(d) { const r = ref(c, fresh()); await r.set(d); return r; } }),
    doc: p => { const i = p.lastIndexOf('/'); return ref(p.slice(0, i), p.slice(i + 1)); }
  };

  /* ---------- photos: private files, shown through links that only work for a while ---------- */
  const urls = new Map, blank = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
  let want = new Set, timer;
  window.photoUrl = id => { const u = urls.get(id); if (u && u.until > Date.now()) return u.url + '#' + id; want.add(id); clearTimeout(timer); timer = setTimeout(sign, 20); return blank + '#' + id; };
  async function sign() {
    const ids = [...want]; want = new Set; if (!ids.length || !sb) return;
    const { data } = await sb.storage.from('photos').createSignedUrls(ids.map(i => i + '.jpg'), 86400).catch(() => ({ data: null }));
    (data || []).forEach((d, i) => {
      if (d.signedUrl) urls.set(ids[i], { url: d.signedUrl, until: Date.now() + 8e7 });
      document.querySelectorAll('img').forEach(m => { if (m.src.startsWith('data:') && m.src.endsWith('#' + ids[i])) { if (d.signedUrl) m.src = d.signedUrl + '#' + ids[i]; else m.dispatchEvent(new Event('error')); } });
    });
  }
  const assets = {
    async upload(blob) { const id = fresh(); const { error } = await sb.storage.from('photos').upload(id + '.jpg', blob, { contentType: 'image/jpeg', cacheControl: '31536000' }); if (error) throw { code: 'upstream_error', message: error.message }; return { id, url: '', sizeBytes: blob.size, contentType: 'image/jpeg' }; },
    async delete(id) { const { error } = await sb.storage.from('photos').remove([id + '.jpg']); if (error) throw { code: 'upstream_error' }; return { deleted: true }; }
  };
  const user = {
    id: async () => me.id, isOwner: async () => !!pair.find(p => p.uid === me.id)?.first, canEdit: async () => true, can: async () => true,
    async profiles(ids) { if (ids.some(i => !pair.some(p => p.uid === i))) await who(); return Object.fromEntries(ids.map(i => [i, { name: pair.find(p => p.uid === i)?.name || '' }])); }
  };
  window.claude = { ready, use: async n => { await ready; return { db, assets, user }[n] || null; } };

  /* ---------- notifications: only for things made for the other, or when it is their turn ---------- */
  const other = () => pair.find(p => p.uid && p.uid !== me.id), sentAt = {};
  function news(c, id, old, d, patch) {
    const has = (a, b) => !!docs.get(key(a, b)), theirs = id.split('_')[0] + '_' + other()?.uid;
    const isNew = !old && (!(d.at > 0) || Date.now() - d.at < 60000);   // "Undo" puts old things back, and that is no news
    let t, g = 'widgets', tag = c, wait = 0;
    if (c === 'mood') { if (d.note && d.note !== old?.note) { t = 'left you a little note.'; g = 'notes'; wait = 5; } }
    else if (c === 'love') { if (!old) { t = 'is thinking of you.'; g = 'notes'; } }
    else if (c === 'live') {
      if (id.startsWith('call_')) { t = 'would love a moment with you. Are you there?'; g = 'notes'; tag = 'call'; wait = 2; }
      else if (id.startsWith('gn_')) { { const u = new Date().getHours(); t = u >= 18 || u < 5 ? 'says goodnight. Sleep well!' : 'says: see you soon!'; } g = 'notes'; tag = 'gn'; wait = 10; }
    }
    else if (c === 'quiz') { if (!old) { t = has('quiz', theirs) ? 'answered today\u2019s question too. Come and compare!' : 'answered today\u2019s question. Your turn?'; g = 'daily'; } }
    else if (c === 'evening') { if (!old) { t = has('evening', theirs) ? 'finished the word quiz too. Who did better?' : 'finished the word quiz. Your turn?'; g = 'daily'; } }
    else if (c === 'games') {
      tag = 'games_' + d.w;
      if (isNew) t = d.w === 'hang' ? 'made a word for you to guess.' : 'is thinking of someone. Can you guess who?';
      else if (d.w === 'hang' && patch?.done === 'won') t = 'guessed your word!'; else if (d.w === 'hang' && patch?.done === 'lost') t = 'ran out of orange slices on your word.';
    } else if (c === 'items') {
      tag = d.w;
      if (d.w === 'half' && isNew) t = has('items', 'half_' + d.round + '_' + other()?.uid) ? 'drew the other half. Come and see it whole!' : 'made a drawing. Can you draw the other half?';
      else if (d.w === 'photo' && isNew) t = 'sent you a picture.';
      else if (d.w === 'open' && isNew) t = 'wrote you a letter for the right moment.';
      else if (d.w === 'open' && patch?.opened) t = 'opened one of your letters.';
      else if (d.w === 'jar' && isNew) { t = 'put something sweet in the jar for you.'; wait = 10; }
      else if (d.w === 'wyr' && isNew) { t = 'answered a Would you rather. What would you pick?'; wait = 10; }
      else if (d.w === 'whoq' && isNew) { t = !d.guess ? 'asked you a question in Who am I?' : d.a === 'yes' ? 'guessed who you were thinking of!' : 'made a guess in Who am I?'; if (!d.guess) wait = 2; }
      else if (d.w === 'whoq' && patch?.a) t = 'answered you in Who am I?';
    }
    if (!t || !other() || Date.now() - (sentAt[tag + t] || 0) < wait * 60000) return;
    sentAt[tag + t] = Date.now(); helper({ do: 'send', text: t, group: g, tag }).then(r => lastOne(r.sent ? 'arrived' : r.phones ? 'refused' : 'none'), e => lastOne(why(e)));
  }
  // The small sender in Supabase. "keepalive" lets it finish when the app is closed right after.
  async function helper(body) {
    const { data } = await sb.auth.getSession(), token = data?.session?.access_token;
    const r = await fetch(clean(cfg.url).replace(/\/(rest\/v1)?\/?$/, '') + '/functions/v1/notify', { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json', apikey: clean(cfg.key), Authorization: 'Bearer ' + token }, body: JSON.stringify(body) }).catch(() => null);
    const j = r ? await r.json().catch(() => ({})) : {};
    if (!r || !r.ok || j.error) throw { status: r?.status || 0, ...j };
    return j;
  }
  // Tells you in the app whether your last notification reached the other phone.
  const lastOne = v => { if (v) keep('nfLast', JSON.stringify([v, Date.now()])); let x; try { x = JSON.parse(keep('nfLast')); } catch { /* nothing sent yet */ } if (!x) return; const n = other()?.name || 'your other half', at = new Date(x[1]).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
    $('nfLast').textContent = 'Your last one, at ' + at + ': ' + (x[0] === 'arrived' ? 'sent to the phone of ' + n + '.' : x[0] === 'none' ? n + ' has notifications off, or has not turned them on yet.' : x[0] === 'refused' ? 'the phone company refused it.' : x[0]); };
  // A phone can keep an old version of the app for days. This looks for a newer one and opens it when you are not busy.
  const V = 10; let looked = 0;
  async function newer() {
    if (document.hidden || Date.now() - looked < 300000) return; looked = Date.now();
    try {
      const n = +((await (await fetch('sw.js?t=' + Date.now(), { cache: 'no-store' })).text()).match(/version (\d+)/)?.[1] || 0), busy = document.querySelector('dialog[open]') || [...document.querySelectorAll('input:not([type=checkbox]):not([type=range]),textarea')].some(x => x.value && x.offsetParent);
      if (!(n > V)) return; if (busy) { looked = Date.now() - 240000; return; }
      if (Date.now() - (+keep('nfTry') || 0) < 600000) return; keep('nfTry', String(Date.now())); location.replace(location.pathname + '?v=' + n);
    } catch { /* no internet */ }
  }
  document.addEventListener('visibilitychange', newer); setInterval(newer, 60000); setTimeout(newer, 4000);
  const can = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const keep = (k, v) => { try { if (v === undefined) return localStorage.getItem(k); v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { return null; } };
  const groups = [...document.querySelectorAll('#nf [data-g]')], offs = () => groups.filter(x => !x.checked).map(x => x.dataset.g);
  let phone = null;
  const nfSay = t => { $('nfMsg').textContent = t || ''; };
  const why = e => e?.status === 404 || !e?.status ? 'The sender in Supabase does not answer. Check that it is called "notify", and that you have internet.' : e.status === 401 ? 'The sender in Supabase does not accept your login (401).' : e.error === 'setup' ? 'The sender works, but its storage does not. Run the notification text in the SQL Editor. (' + (e.note || '') + ')' : 'That did not work (' + e.status + '). Please try again.';
  function drawNf() {
    const on = !!phone && can && Notification.permission === 'granted', no = can && Notification.permission === 'denied', ios = /iPhone|iPad/.test(navigator.userAgent);
    $('nfOn').hidden = on || no || !can; $('nfSet').hidden = !on;
    $('nfT').textContent = on ? 'They are on for this phone. Choose what you want to hear about.' : no ? 'Your phone blocks them for this app. You can change that in the settings of your phone, under Notifications.' : can ? 'Get a small message when ' + (other()?.name || 'your other half') + ' does something for you. It never shows what was written.' : ios ? 'Open the app with the orange icon on your home screen. Notifications only work there.' : 'This browser cannot show notifications.';
    $('nfAsk').hidden = on || no || !can || !!keep('nfNo'); $('nfWho').textContent = other()?.name || 'your other half';
  }
  async function turnOn() {
    if (await Notification.requestPermission() !== 'granted') { drawNf(); return; }
    const { key: k } = await helper({ do: 'key' }), reg = await navigator.serviceWorker.ready;
    const raw = Uint8Array.from(atob(k.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
    let s = await reg.pushManager.getSubscription();
    if (s && s.options?.applicationServerKey && btoa(String.fromCharCode(...new Uint8Array(s.options.applicationServerKey))) !== btoa(String.fromCharCode(...raw))) { await s.unsubscribe(); s = null; }
    s = s || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: raw });
    await helper({ do: 'on', sub: s.toJSON(), off: offs() }); phone = s; keep('nfPhone', me.id);
  }
  async function forget() { const s = phone; phone = null; keep('nfPhone', null); if (s) { await helper({ do: 'off', endpoint: s.endpoint }).catch(() => {}); await s.unsubscribe().catch(() => {}); } }
  async function bootNf() {
    try { const o = JSON.parse(keep('nfOff') || '[]'); groups.forEach(x => { x.checked = !o.includes(x.dataset.g); }); } catch { /* all on */ }
    drawNf(); lastOne(); if (!can) return;
    try {
      const reg = await navigator.serviceWorker.register('sw.js'); const s = await reg.pushManager.getSubscription();
      if (s && keep('nfPhone') === me.id && Notification.permission === 'granted') { phone = s; helper({ do: 'on', sub: s.toJSON(), off: offs() }).catch(() => {}); }
    } catch { /* no notifications in this browser */ }
    drawNf();
  }
  const clickOn = async e => {
    const b = e.currentTarget; b.disabled = true; nfSay('One moment'); $('nfAskMsg').textContent = '';
    try { await turnOn(); nfSay(phone ? 'Done! Send yourself a test to see how it looks.' : ''); if (phone && b.id === 'nfYes') { $('nf').open = true; $('nf').scrollIntoView({ block: 'center' }); } }
    catch (x) { const t = x?.status !== undefined ? why(x) : 'Your phone did not allow it. Please try again.'; nfSay(t); $('nfAskMsg').textContent = t; }
    b.disabled = false; drawNf();
  };
  $('nfOn').onclick = $('nfYes').onclick = clickOn;
  $('nfLater').onclick = () => { keep('nfNo', '1'); drawNf(); };
  $('nfOff').onclick = async () => { await forget(); keep('nfNo', '1'); nfSay('They are off for this phone.'); drawNf(); };
  $('nfTest').onclick = async () => { nfSay('Sending'); try { const r = await helper({ do: 'test', endpoint: phone?.endpoint }); nfSay(r.sent ? 'Sent! It should arrive within a few seconds.' : r.phones ? 'The phone company refused it (' + (r.out?.[0]?.status || 0) + ' ' + (r.out?.[0]?.note || '') + ').' : 'This phone is not known yet. Turn them off and on again.'); } catch (x) { nfSay(why(x)); } };
  groups.forEach(x => { x.onchange = async () => { keep('nfOff', JSON.stringify(offs())); try { await helper({ do: 'on', sub: phone.toJSON(), off: offs() }); nfSay('Saved'); } catch (e) { nfSay(why(e)); } }; });

  /* ---------- who is here ---------- */
  async function who() { const { data, error } = await sb.rpc('couple'); if (error) throw error; pair = data || []; return pair; }
  async function enter(session) {
    me = session.user;
    try { await who(); } catch (e) { show(true); say(e.code === 'PGRST202' ? 'The storage is not set up yet. Run the text file in Supabase first.' : 'No connection right now. Check your internet and try again.'); return; }
    if (!pair.some(p => p.uid === me.id)) { await sb.auth.signOut({ scope: 'local' }); show(true); say('This login is not one of the two people of this app.'); return; }
    show(false); setTimeout(() => { $('lgPass').value = ''; }, 1500); if (started) return; started = true; start(); bootNf();
    const pull = () => load().catch(() => {});
    await pull(); if (!loaded) { const t = setInterval(() => loaded ? clearInterval(t) : pull(), 4000); }
    sb.channel('ours').on('postgres_changes', { event: '*', schema: 'public', table: 'docs' }, p => {
      const n = p.new?.c ? p.new : null, o = n || p.old; if (!o?.c || pending.has(key(o.c, o.id)) || !loaded) return;
      if (n) { if (n.data === undefined) { pull(); return; } put(n.c, n.id, n.data); } else docs.delete(key(o.c, o.id)); fire(o.c);
    }).subscribe(s => { const was = live; live = s === 'SUBSCRIBED'; if (live && !was && Date.now() - last > 3000) pull(); });
    setInterval(() => { if (!document.hidden && !live) pull(); }, 20000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden && Date.now() - last > 5000) pull(); });
  }
  const jwtRole = k => { try { return JSON.parse(atob(k.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).role; } catch { return ''; } };
  async function boot() {
    const k = clean(cfg.key), u = clean(cfg.url).replace(/\/(rest\/v1)?\/?$/, '');
    if (k.startsWith('sb_secret_') || jwtRole(k) === 'service_role') { $('lgForm').hidden = true; say('Stop: config.js holds the SECRET key. Replace it with the publishable key, and make a new secret key in Supabase.'); return; }
    if (!/^https:\/\/[a-z0-9.-]+$/i.test(u) || !/^(sb_publishable_|eyJ)/.test(k)) { $('lgForm').hidden = true; say('Almost there. Fill in config.js with your two values from Supabase.'); return; }
    sb = window.supabase.createClient(u, k, { auth: { persistSession: true, autoRefreshToken: true } });
    const { data } = await sb.auth.getSession().catch(() => ({ data: {} }));
    if (data?.session) enter(data.session); else { say(''); $('lgForm').hidden = false; }
  }
  $('lgForm').onsubmit = async e => {
    e.preventDefault(); const b = $('lgGo'); b.disabled = true; say('One moment', true);
    let r; try { r = await sb.auth.signInWithPassword({ email: clean($('lgMail').value), password: $('lgPass').value }); } catch (x) { r = { error: x }; }
    b.disabled = false;
    if (r.error) { say(r.error.status === 400 ? 'That email and password do not match.' : 'No connection right now. Check your internet and try again.'); return; }
    say(''); if (started) location.reload(); else enter(r.data.session);
  };
  $('lgOut').onclick = async () => { await forget(); await sb.auth.signOut({ scope: 'local' }); location.reload(); };
  $('pwForm').onsubmit = async e => {
    e.preventDefault(); const p = $('pwNew').value; $('pwMsg').textContent = 'One moment';
    const { error } = await sb.auth.updateUser({ password: p }).catch(x => ({ error: x }));
    $('pwMsg').textContent = error ? 'That did not work: ' + (error.message || 'try again') : 'Your new password is saved.'; if (!error) $('pwNew').value = '';
  };
  boot();
})();
