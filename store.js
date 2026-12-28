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
  async function write(c, id, next, send) {
    const k = key(c, id), old = docs.get(k);
    pending.set(k, (pending.get(k) || 0) + 1);
    if (next) put(c, id, next); else docs.delete(k);
    fire(c);
    let error;
    try { ({ error } = await send()); } catch (e) { error = e; }
    const n = pending.get(k) - 1; n ? pending.set(k, n) : pending.delete(k);
    if (error) { if (old) docs.set(k, old); else docs.delete(k); fire(c); throw code(error); }
  }
  const ref = (c, id) => ({
    id, path: c + '/' + id,
    async get() { const d = docs.get(key(c, id)); return d ? snap(d) : { id, exists: false, data: () => undefined, metadata: { fromCache: !loaded, hasPendingWrites: false } }; },
    set: data => write(c, id, data, () => sb.from('docs').upsert({ c, id, data, at: new Date().toISOString() }, { onConflict: 'c,id' })),
    update: data => { const d = docs.get(key(c, id)); return d ? write(c, id, merge(d.data, data), () => sb.rpc('merge_doc', { p_c: c, p_id: id, p_data: data })) : Promise.reject({ code: 'invalid_argument', message: 'missing' }); },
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

  /* ---------- who is here ---------- */
  async function who() { const { data, error } = await sb.rpc('couple'); if (error) throw error; pair = data || []; return pair; }
  async function enter(session) {
    me = session.user;
    try { await who(); } catch (e) { show(true); say(e.code === 'PGRST202' ? 'The storage is not set up yet. Run the text file in Supabase first.' : 'No connection right now. Check your internet and try again.'); return; }
    if (!pair.some(p => p.uid === me.id)) { await sb.auth.signOut({ scope: 'local' }); show(true); say('This login is not one of the two people of this app.'); return; }
    show(false); if (started) return; started = true; start();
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
    $('lgPass').value = ''; say(''); if (started) location.reload(); else enter(r.data.session);
  };
  $('lgOut').onclick = async () => { await sb.auth.signOut({ scope: 'local' }); location.reload(); };
  $('pwForm').onsubmit = async e => {
    e.preventDefault(); const p = $('pwNew').value; $('pwMsg').textContent = 'One moment';
    const { error } = await sb.auth.updateUser({ password: p }).catch(x => ({ error: x }));
    $('pwMsg').textContent = error ? 'That did not work: ' + (error.message || 'try again') : 'Your new password is saved.'; if (!error) $('pwNew').value = '';
  };
  boot();
})();
