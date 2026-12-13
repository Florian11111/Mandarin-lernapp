/* Offline-Modus für die Desktop-App (Tauri): komplette Lernlogik lokal, Sync mit dem Server wenn erreichbar.
   Aktiv nur in der App oder mit ?local=1 – auf dem Server selbst passiert nichts. */
(() => {
  if (!(window.__TAURI__ || location.search.includes('local=1'))) return;
  window.LOCAL = true;

  /* ---------- Speicher (IndexedDB) ---------- */
  const idb = new Promise((res, rej) => {
    const r = indexedDB.open('chinesisch', 1);
    r.onupgradeneeded = () => { r.result.createObjectStore('kv'); r.result.createObjectStore('files'); };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  const tx = async (store, mode, fn) => {
    const db = await idb;
    return new Promise((res, rej) => {
      const t = db.transaction(store, mode), o = t.objectStore(store), r = fn(o);
      t.oncomplete = () => res(r && r.result); t.onerror = () => rej(t.error);
    });
  };
  const kvGet = k => tx('kv', 'readonly', o => o.get(k));
  const kvSet = (k, v) => tx('kv', 'readwrite', o => o.put(v, k));
  const fileGet = k => tx('files', 'readonly', o => o.get(k));
  const fileSet = (k, v) => tx('files', 'readwrite', o => o.put(v, k));
  const fileKeys = () => tx('files', 'readonly', o => o.getAllKeys());

  const EMPTY = () => ({ words: [], cards: [], sentences: [], parts: [], part_progress: [], word_parts: [], syllables: [], pushed: 0, synced: 0, sylDirty: {}, media: {} });
  let S = EMPTY(), ix = {}, version = 0, saveT = null;

  function index() {
    ix = { W: {}, C: {}, Sn: {}, parts: {}, pp: {}, wp: {}, syl: {}, hz: {} };
    S.words.forEach(w => { ix.W[w.id] = w; });
    S.cards.forEach(c => { ix.C[c.id] = c; (ix.hz[c.word_id] ||= {})[c.type] = c; });
    S.sentences.forEach(s => { ix.Sn[s.id] = s; });
    S.parts.forEach(p => { ix.parts[p.part] = p; });
    S.part_progress.forEach(p => { ix.pp[p.part] = p; });
    S.word_parts.forEach(r => { ix.wp[r.part] = (ix.wp[r.part] || 0) + 1; });
    S.syllables.forEach(s => { ix.syl[s.base] = s; });
  }
  const save = () => { version++; clearTimeout(saveT); saveT = setTimeout(() => kvSet('db', S).catch(console.error), 250); };

  /* ---------- Netzwerk (in der App über Rust, sonst fetch) ---------- */
  const server = () => (localStorage.getItem('cn_server') || 'http://100.83.138.114:8770').replace(/\/$/, '');
  window.cnSetServer = u => { localStorage.setItem('cn_server', u); };
  window.cnGetServer = server;
  async function netBytes(url, post) {
    const inv = window.__TAURI__ && window.__TAURI__.core && window.__TAURI__.core.invoke;
    if (inv) {
      const r = post ? await inv('net_post', { url, body: JSON.stringify(post) }) : await inv('net_get', { url });
      return r instanceof ArrayBuffer ? r : new Uint8Array(r).buffer;
    }
    const ac = new AbortController(), to = setTimeout(() => ac.abort(), 60000);
    try {
      const r = await fetch(url, post ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(post), signal: ac.signal } : { signal: ac.signal });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.arrayBuffer();
    } finally { clearTimeout(to); }
  }
  const netJson = async (path, post) => JSON.parse(new TextDecoder().decode(await netBytes(server() + path, post)));

  /* ---------- Medien ---------- */
  const urlCache = {};
  async function media(path) {            // '/images/12.jpg' -> blob:-URL (oder '')
    if (!path) return '';
    return './data' + path.split('?')[0];       // Standalone: alles liegt im Programm
  }
  window.cnMedia = media;

  /* ---------- SRS (Port von app/srs.py) ---------- */
  const DAY = 86400, STEPS = [60, 600], GRADES = ['again', 'hard', 'good', 'easy'];
  function apply(card, grade) {
    let { state: st, step, ease, interval: ivl, lapses } = card, delay;
    if (st === 'new' || st === 'learning') {
      if (grade === 'again') { st = 'learning'; step = 0; delay = STEPS[0]; }
      else if (grade === 'hard') { st = 'learning'; step = 1; delay = STEPS[1]; }
      else if (grade === 'good') { st = 'review'; ivl = Math.max(ivl, 1); delay = ivl * DAY; }
      else { st = 'review'; ivl = Math.max(ivl, 4); delay = ivl * DAY; }
    } else if (grade === 'again') {
      lapses += 1; ease = Math.max(1.3, ease - 0.2); st = 'learning'; step = 0; delay = STEPS[0]; ivl = Math.max(1, Math.round(ivl * 0.3));
    } else if (grade === 'hard') {
      ease = Math.max(1.3, ease - 0.15); ivl = Math.max(ivl + 1, Math.round(ivl * 1.2)); delay = ivl * DAY;
    } else if (grade === 'good') {
      ivl = Math.max(ivl + 1, Math.round(ivl * ease)); delay = ivl * DAY;
    } else {
      ease += 0.15; ivl = Math.max(ivl + 2, Math.round(ivl * ease * 1.3)); delay = ivl * DAY;
    }
    return { state: st, step, ease, interval: ivl, delay, lapses };
  }
  const fmt = sec => sec < 3600 ? `${Math.max(1, Math.round(sec / 60))} min` : sec < DAY ? `${Math.round(sec / 3600)} h`
    : (sec / DAY < 60 ? `${(sec / DAY).toFixed(0)} d` : `${(sec / DAY / 30).toFixed(1)} mo`);
  const preview = card => Object.fromEntries(GRADES.map(g => [g, fmt(apply(card, g).delay)]));

  /* ---------- Karten-JSON (Port von server.py) ---------- */
  const UNDO = ['state', 'step', 'ease', 'interval', 'due', 'reps', 'lapses', 'first_seen', 'last_seen'];
  const FOLLOW_TYPES = ['pinyin', 'hoeren', 'shoeren'], NO_HEAR = ['呢', '吗', '的', '了', '吧'];
  const NEED_SEEN = 5, NEED_WORDS = 3, MIN_NEW = 5, FOLLOW_MULT = 1.5, FOLLOW_GAP = 300;
  const partState = (seen, words, col) => col ? 'collected' : (seen >= NEED_SEEN && words >= NEED_WORDS ? 'ready' : 'open');
  function partRow(part) {
    const g = ix.pp[part], nw = ix.wp[part] || 0, seen = g ? g.seen : 0;
    return { part, seen, words: nw, state: partState(seen, nw, g ? g.collected_at : 0) };
  }
  function tree(raw, root = true) {
    if (!raw) return null;
    const n = typeof raw === 'string' ? JSON.parse(raw) : raw, out = { z: n.z };
    if (!root) {
      const p = ix.parts[n.z], r = partRow(n.z);
      Object.assign(out, { m: p ? p.meaning : '', p: p ? p.pinyin : '', alt: p ? (p.alt || '') : '', seen: r.seen, words: r.words, state: r.state });
    }
    if (n.k && n.k.length) out.k = n.k.map(k => tree(k, false));
    return out;
  }
  async function cardJson(c) {
    const w = ix.W[c.word_id];
    const card = { id: c.id, type: c.type, state: c.state, step: c.step, ease: c.ease, interval: c.interval, lapses: c.lapses, reps: c.reps };
    const word = { id: w.id };
    for (const k of ['hanzi', 'pinyin', 'meaning', 'unit', 'deutsch', 'teile', 'geschichte', 'klangwort', 'pinyin_hint', 'text_status', 'image_status']) word[k] = w[k];
    if (c.type === 'pinyin') word.silben = (w.syl || []).map(s => { const r = ix.syl[s.base]; return { ...s, wort: r ? r.wort : '', teil: r ? r.teil : '' }; });
    if (c.type === 'hanzi') word.tree = tree(w.tree);
    word.image = w.image ? await media('/images/' + w.image) : '';
    return { card, word, buttons: preview(card) };
  }
  function hearJson(c) {                  // Hör-Karte zu einem Satz (word_id = -Satz-ID)
    const s = ix.Sn[-c.word_id];
    const card = { id: c.id, type: c.type, state: c.state, step: c.step, ease: c.ease, interval: c.interval, lapses: c.lapses, reps: c.reps };
    const word = { id: s.id }; for (const k of ['hanzi', 'pinyin', 'english', 'deutsch', 'kind', 'unit']) word[k] = s[k];
    return { card, word, buttons: preview(card) };
  }
  const strength = rows => {
    const v = rows.filter(r => r.state !== 'new').map(r => Math.max(0, r.state === 'review' ? Math.min(r.interval, 21) / 21 - 0.1 * Math.min(r.lapses, 3) : 0));
    return v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0;
  };
  const jsn = async (kind, r) => kind === 'h' ? hearJson(r) : kind === 's' ? sentJson(r) : cardJson(r);
  function sentJson(s) {
    const card = { state: s.state, step: s.step, ease: s.ease, interval: s.interval, lapses: s.lapses, reps: s.reps, id: 's' + s.id, type: 'satz' };
    const word = {}; for (const k of ['hanzi', 'pinyin', 'english', 'deutsch', 'kind', 'unit']) word[k] = s[k];
    return { card, word, buttons: preview(card) };
  }

  /* ---------- /api/next ---------- */
  async function next(q) {
    const t = Date.now() / 1000, h = Math.max(t, +(q.until || 0));   // Vorarbeiten: Karten zeigen, die bis „until“ fällig werden
    const us = new Set(q.units ? q.units.split(',').map(Number) : [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    const newN = +(q.new ?? 10), since = +(q.since ?? 0), newS = +(q.new_s ?? 5);
    const cunit = c => c.word_id > 0 ? (ix.W[c.word_id] || {}).unit : (ix.Sn[-c.word_id] || {}).unit;
    const wc = S.cards.filter(c => c.word_id > 0 && us.has(cunit(c)));
    const hc = S.cards.filter(c => c.type === 'shoeren' && c.word_id < 0 && us.has(cunit(c)));
    const sw = S.sentences.filter(s => us.has(s.unit));
    const lrn = x => x.state === 'learning', act = x => x.state === 'learning' || x.state === 'review';
    const items = [...wc.map(r => ['c', r]), ...hc.map(r => ['h', r]), ...sw.map(r => ['s', r])];
    const active = items.filter(i => act(i[1]));
    const aheadSince = +(q.ahead_since || 0), avoid = +(q.avoid || 0);
    const other = (lst, key = x => x) => (avoid && lst.find(x => key(x) !== avoid)) || lst[0];   // gleiches Wort wie zuletzt nur, wenn nichts anderes da ist
    const wk = i => i[0] === 'c' ? i[1].word_id : 0;
    const isDue = i => i[1].due <= t || (i[1].due <= h && i[1].last_seen < aheadSince);   // Vorarbeiten: in dieser Runde Beantwortetes nicht erneut
    const dueItems = active.filter(isDue).sort((a, b) => a[1].due - b[1].due);
    const nWait = active.filter(i => lrn(i[1]) && !isDue(i)).length;
    const wordsToday = S.cards.filter(c => c.type === 'hanzi' && c.first_seen >= since && c.first_seen > 0).length;
    const wordLeft = Math.max(0, newN - wordsToday);
    const newHanzi = wc.filter(c => c.type === 'hanzi' && c.state === 'new' && ix.W[c.word_id].text_status === 'done')
      .sort((a, b) => (cunit(a) - cunit(b)) || (a.word_id - b.word_id));
    const nW = Math.min(wordLeft, newHanzi.length);
    // Folgekarten: wackelige Wörter zuerst, feste Wörter rutschen nach hinten
    const cand = [];
    const byWord = {}; wc.forEach(c => { (byWord[c.word_id] ||= {})[c.type] = c; });
    for (const [wid, d] of Object.entries(byWord)) {
      const h = d.hanzi, p = d.pinyin, ho = d.hoeren;
      if (!h || !h.first_seen) continue;
      const stg = strength(Object.values(d)), u = ix.W[wid].unit;
      if (p && p.state === 'new' && t - h.first_seen >= FOLLOW_GAP) cand.push([stg, u, +wid, 0, 'c', p]);
      if (ho && ho.state === 'new' && !NO_HEAR.includes(ix.W[wid].hanzi) && p && p.first_seen && t - p.first_seen >= FOLLOW_GAP) cand.push([stg, u, +wid, 1, 'c', ho]);
    }
    for (const r of hc) {
      const sr = ix.Sn[-r.word_id];
      if (r.state === 'new' && sr && sr.first_seen && t - sr.first_seen >= FOLLOW_GAP) cand.push([strength([sr]), sr.unit, 1e6 + sr.id, 2, 'h', r]);
    }
    cand.sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]) || (a[2] - b[2]) || (a[3] - b[3]));
    const followToday = S.cards.filter(c => FOLLOW_TYPES.includes(c.type) && c.first_seen >= since && c.first_seen > 0).length;
    const followLeft = Math.max(0, Math.max(Math.ceil(FOLLOW_MULT * newN), MIN_NEW) - followToday);
    const nF = Math.min(followLeft, cand.length);
    const seenHz = new Set(S.cards.filter(c => c.type === 'hanzi' && c.first_seen > 0).map(c => ix.W[c.word_id].hanzi));
    const sLeft = newS - S.sentences.filter(s => s.first_seen >= since && s.first_seen > 0).length;
    const sAvail = sLeft > 0 ? sw.filter(s => s.state === 'new').sort((a, b) => (a.unit - b.unit) || (a.id - b.id))
      .filter(s => JSON.parse(s.needs || '[]').every(n => seenHz.has(n))) : [];
    const nSNew = sLeft > 0 ? Math.min(sLeft, sAvail.length) : 0;
    const hz = S.cards.filter(c => c.type === 'hanzi');
    const out = { counts: { due: dueItems.length, new: nW, new_s: nSNew, follow: nF, waiting: nWait }, known: { words: hz.filter(c => c.state === 'review').length, seen: hz.filter(c => c.first_seen > 0).length } };
    if (q.force) {
      const f = String(q.force);
      if (f.startsWith('s')) { const fr = ix.Sn[f.slice(1)]; if (fr) return { ...out, ...sentJson(fr) }; }
      else { const fr = ix.C[f]; if (fr) return { ...out, ...(fr.type === 'shoeren' ? hearJson(fr) : await cardJson(fr)) }; }
    }
    const dueL = other(dueItems.filter(i => lrn(i[1])), wk);
    if (dueL) return { ...out, ...(await jsn(...dueL)) };
    const rev = other(dueItems, wk), cats = {};
    if (nW) cats.w = nW;
    if (nF) cats.f = nF;
    if (sAvail[0]) cats.s = nSNew;
    let pick = null;
    const keys = Object.keys(cats);
    if (keys.length) {
      let pNew = 1;
      if (rev) {
        const tot = keys.reduce((a, k) => a + cats[k], 0);
        pNew = tot / (Math.max(1, dueItems.length) + tot);
        if (wordsToday < MIN_NEW && nW) pNew = Math.max(pNew, 0.35);
      }
      if (Math.random() < pNew) {
        if (wordsToday < MIN_NEW && cats.w) cats.w = Math.max(cats.w, keys.filter(k => k !== 'w').reduce((a, k) => a + cats[k], 0));
        let r = Math.random() * keys.reduce((a, k) => a + cats[k], 0), k = keys[0];
        for (const kk of keys) { r -= cats[kk]; if (r <= 0) { k = kk; break; } }
        pick = k === 'w' ? ['c', newHanzi[0]] : k === 'f' ? (x => [x[4], x[5]])(other(cand, x => x[2])) : ['s', sAvail[0]];
      }
    }
    if (pick) return { ...out, ...(await jsn(...pick)) };
    if (rev) return { ...out, ...(await jsn(...rev)) };
    const early = other(active.filter(i => lrn(i[1])).sort((a, b) => a[1].due - b[1].due), wk);
    if (early) return { ...out, ...(await jsn(...early)) };
    const dues = active.map(i => i[1].due);
    out.wait = dues.length ? Math.min(...dues) - t : null;
    return out;
  }

  /* ---------- übrige Endpunkte ---------- */
  function answer(b) {
    if (!GRADES.includes(b.grade)) throw new Error('grade');
    const id = String(b.id), sent = id.startsWith('s');
    const row = sent ? ix.Sn[id.slice(1)] : ix.C[id];
    if (!row) throw new Error('404');
    const r = apply(row, b.grade), t = Date.now() / 1000;
    const prev = Object.fromEntries(UNDO.map(k => [k, row[k]]));
    Object.assign(row, { state: r.state, step: r.step, ease: r.ease, interval: r.interval, due: t + r.delay, lapses: r.lapses, reps: row.reps + 1, last_seen: t });
    if (!row.first_seen) row.first_seen = t;
    save(); schedulePush();
    return { ok: true, prev };
  }
  function undo(b) {
    const id = String(b.id), row = id.startsWith('s') ? ix.Sn[id.slice(1)] : ix.C[id];
    if (!row || !b.prev) throw new Error('400');
    Object.assign(row, b.prev, { last_seen: Date.now() / 1000 });   // last_seen = jetzt, damit der Sync es übernimmt
    save(); schedulePush(); return { ok: true };
  }
  function stats() {
    const byU = {};
    S.words.forEach(w => { const u = (byU[w.unit] ||= { unit: w.unit, words: 0, text: 0, images: 0 }); u.words++; u.text += w.text_status === 'done'; u.images += w.image_status === 'done'; });
    const cards = {}; S.cards.forEach(c => { cards[c.state] = (cards[c.state] || 0) + 1; });
    return { units: Object.values(byU).sort((a, b) => a.unit - b.unit), cards,
      mature: S.cards.filter(c => c.state === 'review' && c.interval >= 21).length,
      errors: S.words.filter(w => w.text_status === 'error' || w.image_status === 'error').length,
      sentences: { total: S.sentences.length, started: S.sentences.filter(s => s.state !== 'new').length, translated: S.sentences.filter(s => s.deutsch).length } };
  }
  async function words(q) {
    const ws = S.words.filter(w => !q.unit || w.unit === +q.unit);
    return Promise.all(ws.map(async w => ({ ...w, image: w.image ? await media('/images/' + w.image) : '' })));
  }
  const touchPart = (part, fn) => {
    const g = (ix.pp[part] ||= (S.part_progress.push({ part, seen: 0, collected_at: 0, last_seen: 0 }), S.part_progress[S.part_progress.length - 1]));
    fn(g); g.last_seen = Date.now() / 1000; save(); schedulePush(); return partRow(part);
  };
  function partsList() {
    const order = { collected: 0, ready: 1, open: 2 };
    return S.parts.map(p => { const r = partRow(p.part), g = ix.pp[p.part]; return { part: p.part, pinyin: p.pinyin, meaning: p.meaning, seen: r.seen, words: r.words, state: r.state, g }; })
      .sort((a, b) => (order[a.state] - order[b.state]) || (b.seen - a.seen) || (b.words - a.words)).map(({ g, ...r }) => r);
  }
  function practice(q) {
    const us = new Set(q.units ? q.units.split(',').map(Number) : [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    const seen = new Set(S.cards.filter(c => c.type === 'hanzi' && c.first_seen > 0).map(c => ix.W[c.word_id].hanzi));
    const pick = (o, ks) => Object.fromEntries(ks.map(k => [k, o[k]]));
    return {
      words: S.words.filter(w => us.has(w.unit)).map(w => ({ ...pick(w, ['id', 'hanzi', 'pinyin', 'meaning', 'deutsch', 'unit']), known: seen.has(w.hanzi) })),
      sentences: S.sentences.filter(s => us.has(s.unit)).map(s => ({ ...pick(s, ['id', 'hanzi', 'pinyin', 'english', 'deutsch', 'kind', 'unit']),
        tokens: s.tokens || Array.from(s.hanzi.replace(/[，。！？、…\s]/g, '')), known: JSON.parse(s.needs || '[]').every(n => seen.has(n)) })),
    };
  }
  const onlineOnly = async (path, opts) => {
    try { return await netJson(path, opts && opts.body); }
    catch { alert('Dafür musst du mit dem Server verbunden sein.'); throw new Error('offline'); }
  };

  window.localApi = async (path, opts) => {
    const u = new URL(path, 'http://x'), p = u.pathname, q = Object.fromEntries(u.searchParams), b = opts && opts.body, m = (opts && opts.method) || (opts ? 'POST' : 'GET');
    if (p === '/api/next') return next(q);
    if (p === '/api/answer') return answer(b);
    if (p === '/api/undo') return undo(b);
    if (p === '/api/stats') return stats();
    if (p === '/api/practice') return practice(q);
    if (p === '/api/words' && m === 'GET') return words(q);
    if (p === '/api/parts' && m === 'GET') return partsList();
    if (p === '/api/parts/see') { if (!ix.wp[b.part]) throw new Error('404'); return touchPart(b.part, g => { g.seen++; }); }
    if (p === '/api/parts/unsee') { if (partRow(b.part).state === 'collected') return partRow(b.part); return touchPart(b.part, g => { g.seen = Math.max(0, g.seen - 1); }); }
    if (p === '/api/parts/collect') {
      if (partRow(b.part).state !== 'ready') throw new Error('noch nicht sammelbar');
      return touchPart(b.part, g => { g.collected_at = Date.now() / 1000; });
    }
    let mm = p.match(/^\/api\/syllables\/(.+)$/);
    if (mm) {
      const base = decodeURIComponent(mm[1]), r = { base, wort: String(b.wort || '').trim(), teil: String(b.teil || '').trim() };
      if (!r.wort || !r.teil) throw new Error('400');
      const cur = ix.syl[base]; if (cur) Object.assign(cur, r); else { S.syllables.push(r); ix.syl[base] = r; }
      S.sylDirty[base] = r; save(); schedulePush(); return { ok: true };
    }
    if (/^\/api\/words\/\d+/.test(p)) {
      const r = await onlineOnly(path, opts);
      if (m === 'PATCH') { const w = ix.W[p.split('/')[3]]; if (w) Object.assign(w, b); save(); }
      return r;
    }
    throw new Error('lokal nicht verfügbar: ' + p);
  };

  window.cnSync = async () => {};
  const schedulePush = () => {};      // kein Server in dieser Version

  window.localReady = (async () => {
    try { const d = await kvGet('db'); if (d && d.words) S = Object.assign(EMPTY(), d); } catch (e) { console.warn(e); }
    if (!S.words.length) {                                  // erster Start: mitgelieferte Daten laden
      const snap = await (await fetch('./data/snapshot.json')).json();
      S = Object.assign(EMPTY(), snap); save();
    }
    index();
  })();
})();
