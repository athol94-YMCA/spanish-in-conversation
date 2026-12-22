/* Spanish in Conversation — standalone app. Data stays on this phone (localStorage + IndexedDB). */
'use strict';
{
const $ = i => document.getElementById(i);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = t => t.getFullYear() + '-' + String(t.getMonth() + 1).padStart(2, '0') + '-' + String(t.getDate()).padStart(2, '0');
const today = () => fmt(new Date());
const addDays = (ds, n) => { const [y, m, d] = ds.split('-').map(Number); return fmt(new Date(y, m - 1, d + n)); };
const dayDiff = (a, b) => { const p = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); }; return Math.round((p(b) - p(a)) / 864e5); };
const shuffle = a => { a = [...a]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const wait = ms => new Promise(r => setTimeout(r, ms));
const WIN = [['Early (5–9)', 5, 9], ['Morning (9–12)', 9, 12], ['Midday (12–2)', 12, 14], ['Afternoon (2–5)', 14, 17], ['Evening (5–9)', 17, 21], ['Late (9+)', 21, 29]];
const win = h => { if (h < 5) h += 24; return (WIN.find(w => h >= w[1] && h < w[2]) || WIN[5])[0]; };
function toast(t, ms = 2600) { const e = $('toast'); e.textContent = t; e.classList.add('on'); clearTimeout(toast.t); toast.t = setTimeout(() => e.classList.remove('on'), ms); }

let SETS = [], L = [], HELP = {}, ORD = [], WORDS = [], LINK = {}; const hasMp3 = id => String(id)[0] !== 'g' && +id <= 1000; // lines 1001+ use the phone's Spanish voice // ORD: sentence ids, most likely to be used first
let st = { start: null, cap: 0, ladder: 1, links: [], day: null, night: {}, baseline: null, len: 'full', auto: true, hist: [] };
let cards = {}, gaps = {}, logs = {};
let view = 'today', P = null, clock = null;

/* ================= storage ================= */
const LS = 'sic2';
function save() { try { localStorage.setItem(LS, JSON.stringify({ st, cards, gaps, logs })); } catch (e) { toast('Could not save on this phone. Storage may be full.'); } }
function load() { try { const o = JSON.parse(localStorage.getItem(LS) || 'null'); if (o) { Object.assign(st, o.st || {}); cards = o.cards || {}; gaps = o.gaps || {}; logs = o.logs || {}; } } catch (e) { } }
try { navigator.storage && navigator.storage.persist && navigator.storage.persist(); } catch (e) { }
// recordings (baseline etc.) in IndexedDB
const IDB = { db: null,
  open() { return this.db ? Promise.resolve(this.db) : new Promise((res, rej) => { const r = indexedDB.open('sic-rec', 1); r.onupgradeneeded = () => r.result.createObjectStore('rec'); r.onsuccess = () => res(this.db = r.result); r.onerror = () => rej(r.error); }); },
  async put(k, v) { const db = await this.open(); return new Promise((res, rej) => { const t = db.transaction('rec', 'readwrite'); t.objectStore('rec').put(v, k); t.oncomplete = res; t.onerror = () => rej(t.error); }); },
  async get(k) { const db = await this.open(); return new Promise(res => { const r = db.transaction('rec').objectStore('rec').get(k); r.onsuccess = () => res(r.result); r.onerror = () => res(null); }); },
  async keys() { const db = await this.open(); return new Promise(res => { const r = db.transaction('rec').objectStore('rec').getAllKeys(); r.onsuccess = () => res(r.result || []); r.onerror = () => res([]); }); } };

/* ================= sentences ================= */
const item = id => { id = String(id); if (id[0] === 'g') { const g = gaps[id]; return g && g.es ? { en: g.en, es: g.es, set: 0 } : null; } const r = L[+id - 1]; return r ? { en: r[0], es: r[1], set: r[2] } : null; };
const setName = n => n ? SETS[n - 1] : 'My gaps';
const learned = c => c && c.state === 'review' && (c.fast || []).length >= 2;
function week() { return st.start ? Math.floor(dayDiff(st.start, today()) / 7) + 1 : 1; }
function capNow() { return st.cap || (week() === 1 ? 6 : week() === 2 ? 5 : 4); }
function currentSet() { for (const i of ORD) if (!cards[i]) return L[i - 1][2]; return 50; }
function setStats(n) { let t = 0, l = 0, a = 0; L.forEach((r, i) => { if (r[2] === n) { t++; const c = cards[i + 1]; if (learned(c)) l++; else if (c) a++; } }); return { t, l, a }; }
function dueIds() { const d = today(); return Object.entries(cards).filter(([id, c]) => c.state !== 'new' && c.due && c.due <= d && item(id))
  .sort((x, y) => (y[0][0] === 'g') - (x[0][0] === 'g') || (y[1].lapses || 0) - (x[1].lapses || 0) || (x[1].due < y[1].due ? -1 : 1)).map(x => x[0]); }

/* Anki-style gate: new lines only while reviews are under control */
function newGate() {
  const due = dueIds().length, h = (st.hist || []).slice(-40), again = h.filter(g => g === 'again').length;
  if (due > 40) return { open: false, why: `You have ${due} reviews due. New lines pause until that's under 40.` };
  if (h.length >= 20 && again / h.length > 0.25) return { open: false, why: `You've missed ${Math.round(again / h.length * 100)}% of your last ${h.length} cards. New lines pause until that drops under 25%.` };
  return { open: true };
}
function ensureDay() {
  const d = today(); if (st.day && st.day.date === d) return st.day.ids;
  if (!st.start) st.start = d;
  const cap = capNow(), ids = [], prev = st.day && st.day.date < d ? st.day.ids : [];
  prev.filter(id => { const c = cards[id]; return item(id) && (!c || c.state === 'learn' || c.state === 'relearn' || c.lastGrade === 'again' || c.lastGrade === 'hard'); }).slice(0, cap).forEach(id => ids.push(String(id)));
  const gate = newGate();
  if (gate.open) {
    Object.values(gaps).filter(g => g.es && !cards[g.id]).sort((a, b) => a.at < b.at ? -1 : 1).forEach(g => { if (ids.length < cap) ids.push(g.id); });
    if (ids.length < cap) ids.push(...pickLines(cap - ids.length, ids));
  }
  st.day = { date: d, ids, gate: gate.open ? '' : gate.why }; save(); return ids;
}
/* ---- words <-> sentences ----
   LINK[sentence id] = for each word of the sentence, which of the top 200 words it is. */
const linkIdx = id => [...new Set((LINK[id] || []).flat())];
const rarity = (() => { let c = null; return i => { if (!c) { c = {}; for (const id in LINK) linkIdx(id).forEach(k => c[k] = (c[k] || 0) + 1); } return 1 / Math.sqrt(c[i] || 1); }; })();
/* next new sentences: stay among the 24 easiest unseen, prefer those that use words he is learning now */
function pickLines(n, skip) {
  const wl = st.wl || {}, pool = [], has = new Set(skip.map(String));
  for (const i of ORD) { if (pool.length >= 24) break; if (!cards[i] && !has.has(String(i))) pool.push(i); }
  const score = (id, pos) => linkIdx(id).reduce((a, k) => a + (wl[k] && wl[k].b < 4 ? rarity(k) * 2 : 0), 0) - pos * 0.05;
  return pool.map((id, pos) => [id, score(id, pos), pos]).sort((a, b) => b[1] - a[1] || a[2] - b[2]).slice(0, n).map(x => String(x[0]));
}
/* top 200 words inside today's sentences, most telling first */
const todayWords = () => { const m = new Map(); (st.day && st.day.date === today() ? st.day.ids : []).forEach(id => linkIdx(id).forEach(k => { if (!m.has(k)) m.set(k, id); })); return m; };
/* a sentence went badly: bring the started words he missed back tomorrow */
function wordsFromMiss(id, res) {
  const per = LINK[id], wl = st.wl; if (!per || !wl) return; const hit = res && res.hit && res.hit.length === per.length ? res.hit : null, tm = addDays(today(), 1);
  per.forEach((ks, i) => { if (hit && hit[i]) return; ks.forEach(k => { const x = wl[k]; if (x && x.b > 0 && x.due > tm && rarity(k) > 0.1) x.due = tm; }); });
}

/* Start the sentences over from the easiest. Keeps words, gaps, session history and recordings; a copy of the old progress allows undo. */
const UNDO = LS + '-before-restart';
let askRestart = false;
function restartLines() {
  try { localStorage.setItem(UNDO, JSON.stringify({ at: today(), cards, day: st.day, hist: st.hist, start: st.start, night: st.night })); }
  catch (e) { toast('Could not save an undo copy, so nothing was changed.'); return; }
  cards = Object.fromEntries(Object.entries(cards).filter(([id]) => id[0] === 'g'));
  st.day = null; st.hist = []; st.start = null; st.night = {};
  P = null; saveCur(); askRestart = false; view = 'today'; save(); render(); toast('Starting over with the easiest sentences.');
}
function undoRestart() {
  let o = null; try { o = JSON.parse(localStorage.getItem(UNDO) || 'null'); } catch (e) { }
  if (!o || !o.cards) return;
  cards = o.cards; st.day = o.day; st.hist = o.hist || []; st.start = o.start; st.night = o.night || {};
  P = null; saveCur(); save(); try { localStorage.removeItem(UNDO); } catch (e) { } render(); toast('Your earlier progress is back.');
}
const hasUndo = () => { try { return !!localStorage.getItem(UNDO); } catch (e) { return false; } };
function addMore(n) { const d = ensureDay(); d.push(...pickLines(n, d)); save(); render(); }

/* ================= scheduler (Anki SM-2 with learning steps) ================= */
const STEPS = [1, 10]; // minutes
function newCard(id) { return { k: id, state: 'new', step: 0, ivl: 0, ease: 2.5, due: null, dueAt: 0, lapses: 0, reps: 0, fast: [], lastGrade: null, bestSound: null }; }
function schedule(id, grade, info, ctx) {
  id = String(id); const d = today(), now = Date.now();
  const c = Object.assign(newCard(id), cards[id]);
  if (c.last && c.last < d && c.lw && c.state === 'review') { ctx.cw[c.lw] = ctx.cw[c.lw] || [0, 0]; ctx.cw[c.lw][1]++; if (grade === 'good' || grade === 'easy') ctx.cw[c.lw][0]++; }
  const fast = (grade === 'good' || grade === 'easy') && info.onset != null && info.onset <= 4000;
  if (fast && !c.fast.includes(d)) c.fast = [...c.fast, d].slice(-4);
  if (c.state === 'new') c.state = 'learn';
  if (c.state === 'learn' || c.state === 'relearn') {
    if (grade === 'again') { c.step = 0; c.dueAt = now + STEPS[0] * 6e4; }
    else if (grade === 'hard') { c.dueAt = now + (c.step === 0 ? 6 : 10) * 6e4; }
    else if (grade === 'good' && c.step + 1 < STEPS.length) { c.step++; c.dueAt = now + STEPS[c.step] * 6e4; }
    else { // graduate
      const base = c.state === 'relearn' ? Math.max(1, c.ivl) : (grade === 'easy' ? 4 : 1);
      c.ivl = grade === 'easy' && c.state === 'relearn' ? base + 1 : base; c.state = 'review'; c.step = 0; c.dueAt = 0; c.due = addDays(d, c.ivl);
    }
    if (c.state !== 'review') c.due = d;
  } else { // review
    if (grade === 'again') { c.lapses++; c.ease = Math.max(1.3, c.ease - 0.2); c.ivl = Math.max(1, Math.round(c.ivl * 0.5)); c.state = 'relearn'; c.step = 0; c.dueAt = now + STEPS[0] * 6e4; c.due = d; }
    else {
      let iv = grade === 'hard' ? c.ivl * 1.2 : grade === 'good' ? c.ivl * c.ease : c.ivl * c.ease * 1.3;
      if (grade === 'hard') c.ease = Math.max(1.3, c.ease - 0.15); if (grade === 'easy') c.ease += 0.15;
      iv = Math.max(c.ivl + 1, iv); if (iv > 3) iv *= 0.95 + Math.random() * 0.1;
      c.ivl = Math.min(365, Math.round(iv)); c.due = addDays(d, c.ivl);
    }
  }
  if (grade !== 'good' && grade !== 'easy') { const y = addDays(d, -1), n = [...(st.night[d] || [])]; if (!n.includes(id)) n.push(id); const o = { [d]: n }; if (st.night[y]) o[y] = st.night[y]; st.night = o; }
  c.reps++; c.last = d; c.lw = win(new Date().getHours()); c.lastGrade = grade;
  if (info.sound != null) c.bestSound = Math.max(c.bestSound || 0, info.sound);
  st.hist = [...(st.hist || []), grade].slice(-60);
  ctx[fast ? 'fast' : grade === 'again' ? 'miss' : 'slow']++;
  cards[id] = c; save(); return c;
}
const nextIvl = (id, g) => { const c = cards[id]; if (!c || c.state !== 'review') return g === 'again' ? '1 min' : g === 'hard' ? '6–10 min' : g === 'good' ? ((c && c.step >= 1) ? '1 day' : '10 min') : '4 days';
  if (g === 'again') return '1 min'; const iv = g === 'hard' ? c.ivl * 1.2 : g === 'good' ? c.ivl * c.ease : c.ivl * c.ease * 1.3; const v = Math.max(c.ivl + 1, Math.round(iv)); return v + (v === 1 ? ' day' : ' days'); };

/* ================= audio out ================= */
const audioEl = new Audio(); audioEl.preload = 'auto';
let voices = []; try { const lv = () => voices = speechSynthesis.getVoices(); lv(); speechSynthesis.onvoiceschanged = lv; } catch (e) { }
function speakTTS(text, lang = 'es', slow) { return new Promise(res => { try { speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(text); u.lang = lang === 'es' ? 'es-MX' : 'en-US'; const v = voices.find(v => lang === 'es' ? /es[-_](MX|US|419)/i.test(v.lang) : /^en/i.test(v.lang)) || voices.find(v => v.lang.startsWith(lang)); if (v) u.voice = v; u.rate = slow ? 0.7 : 1; u.onend = u.onerror = () => res(); speechSynthesis.speak(u); } catch (e) { res(); } }); }
function play(id, slow) {
  stopAudio(); id = String(id); const it = item(id); if (!it) return Promise.resolve();
  if (!hasMp3(id)) return speakTTS(it.es, 'es', slow);
  return new Promise(res => { audioEl.src = 'audio/' + String(id).padStart(4, '0') + '.mp3'; audioEl.playbackRate = slow ? 0.7 : 1; try { audioEl.preservesPitch = true; } catch (e) { }
    audioEl.onended = audioEl.onerror = () => res(); audioEl.play().catch(() => res()); });
}
function stopAudio() { try { audioEl.pause(); audioEl.onended = null; } catch (e) { } try { speechSynthesis.cancel(); } catch (e) { } }
// decoded reference audio for comparison
const refCache = new Map();
async function refPrepared(id) {
  if (refCache.has(id)) return refCache.get(id);
  const buf = await (await fetch('audio/' + String(id).padStart(4, '0') + '.mp3')).arrayBuffer();
  const ac = new (window.OfflineAudioContext || window.webkitOfflineAudioContext)(1, 16000 * 12, 16000);
  const dec = await ac.decodeAudioData(buf);
  const p = Speech.prepare(resample(dec.getChannelData(0), dec.sampleRate));
  refCache.set(id, p); if (refCache.size > 40) refCache.delete(refCache.keys().next().value); return p;
}
function resample(x, from) { if (from === 16000) return Float32Array.from(x); const r = from / 16000, n = Math.floor(x.length / r), y = new Float32Array(n);
  if (r > 1) { for (let i = 0; i < n; i++) { const a = Math.floor(i * r), b = Math.min(x.length, Math.floor((i + 1) * r)); let s = 0; for (let k = a; k < b; k++) s += x[k]; y[i] = s / Math.max(1, b - a); } }
  else for (let i = 0; i < n; i++) { const p = i * r, a = Math.floor(p), f = p - a; y[i] = x[a] * (1 - f) + (x[a + 1] || 0) * f; }
  return y; }

/* ================= microphone ================= */
const SR_API = window.SpeechRecognition || window.webkitSpeechRecognition;
const Mic = { ctx: null, stream: null, node: null, src: null, busy: false, cancel: null,
  async open() {
    if (this.stream && this.stream.active) return;
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    this.ctx = this.ctx || new (window.AudioContext || window.webkitAudioContext)();
    if (this.ctx.state === 'suspended') await this.ctx.resume();
    this.src = this.ctx.createMediaStreamSource(this.stream);
  },
  close() { try { this.stream && this.stream.getTracks().forEach(t => t.stop()); } catch (e) { } this.stream = null; },
  /* listen once: auto-stops after ~0.9 s of silence. Returns {pcm, text, alts, onset, words?} */
  async listen({ lang = 'es-MX', since = Date.now(), maxMs = 9000, onLevel } = {}) {
    await this.open(); this.busy = true;
    const ctx = this.ctx, chunks = []; let speech = false, onset = null, lastVoice = 0, floor = 0.004, n = 0, peak = 0;
    const node = ctx.createScriptProcessor(2048, 1, 1); this.src.connect(node); node.connect(ctx.destination);
    const text = null, alts = [];
    const t0 = Date.now();
    const done = new Promise(res => {
      this.cancel = () => res('cancel');
      node.onaudioprocess = e => {
        const x = e.inputBuffer.getChannelData(0); chunks.push(Float32Array.from(x));
        let s = 0; for (let i = 0; i < x.length; i++) s += x[i] * x[i]; const rms = Math.sqrt(s / x.length); peak = Math.max(peak, rms);
        if (n < 6) floor = Math.max(floor, rms * 1.2); n++;
        const th = Math.max(floor * 2.5, 0.012);
        if (onLevel) onLevel(Math.min(1, rms / 0.15));
        const now = Date.now();
        if (rms > th) { if (!speech) { speech = true; if (onset == null) onset = now - since; } lastVoice = now; }
        if (speech && now - lastVoice > 900) res('silence');
        if (now - t0 > maxMs) res('max');
      };
    });
    const why = await done; node.onaudioprocess = null; try { this.src.disconnect(node); node.disconnect(); } catch (e) { }
    this.busy = false; this.cancel = null;
    if (why === 'cancel') return null;
    let len = 0; chunks.forEach(c => len += c.length); const all = new Float32Array(len); let o = 0; chunks.forEach(c => { all.set(c, o); o += c.length; });
    return { pcm: peak > 0.003 ? resample(all, ctx.sampleRate) : null, text, alts, onset, heard: speech || !!text };
  },
  /* words only, through Chrome's speech recognition (the phone can't share the mic with the recorder) */
  listenSR({ lang = 'es-MX', since = Date.now(), maxMs = 9000 } = {}) {
    this.close(); if (!SR_API) return Promise.resolve(null); this.busy = true;
    return new Promise(res => {
      let alts = [], text = null, onset = null, heard = false, fin = false, t;
      const rec = new SR_API(); rec.lang = lang; rec.interimResults = true; rec.maxAlternatives = 4; rec.continuous = false;
      const end = why => { if (fin) return; fin = true; clearTimeout(t); this.busy = false; this.cancel = null; try { rec.abort(); } catch (e) { }
        if (!alts.length && text) alts = [text];
        res(why === 'cancel' ? null : { pcm: null, text, alts, onset, heard: heard || !!text, err: why }); };
      rec.onspeechstart = () => { heard = true; if (onset == null) onset = Date.now() - since; };
      rec.onresult = e => { const r = e.results[e.results.length - 1]; heard = true; if (onset == null) onset = Date.now() - since - 400;
        if (r.isFinal) { alts = Array.from(r).map(x => x.transcript); text = alts[0]; end('final'); } else text = r[0].transcript; };
      rec.onerror = e => { if (e.error === 'not-allowed') toast('Microphone blocked. Tap the lock icon by the address bar, then Permissions.', 5000); end(e.error); };
      rec.onend = () => end('end');
      t = setTimeout(() => end('max'), maxMs); this.cancel = () => end('cancel');
      try { rec.start(); } catch (e) { end('start'); }
    });
  } };

/* ================= scoring ================= */
const NUM = { '0': 'cero', '1': 'uno', '2': 'dos', '3': 'tres', '4': 'cuatro', '5': 'cinco', '6': 'seis', '7': 'siete', '8': 'ocho', '9': 'nueve', '10': 'diez', '12': 'doce', '13': 'trece', '15': 'quince', '20': 'veinte', '30': 'treinta' };
const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9ñ\s']/g, ' ').split(/\s+/).filter(Boolean).map(w => NUM[w] || w);
function align(ref, hyp) { // LCS word alignment → which reference words were said
  const n = ref.length, m = hyp.length, D = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = 1; i <= n; i++) for (let j = 1; j <= m; j++) D[i][j] = ref[i - 1] === hyp[j - 1] ? D[i - 1][j - 1] + 1 : Math.max(D[i - 1][j], D[i][j - 1]);
  const hit = new Array(n).fill(false); let i = n, j = m;
  while (i > 0 && j > 0) { if (ref[i - 1] === hyp[j - 1]) { hit[i - 1] = true; i--; j--; } else if (D[i - 1][j] >= D[i][j - 1]) i--; else j--; }
  const extra = Math.max(0, m - D[n][m]);
  return { hit, score: n ? Math.max(0, (D[n][m] - extra * 0.5) / n) : 0 };
}
function wordScore(target, alts) {
  const ref = norm(target); let best = { hit: new Array(ref.length).fill(false), score: 0, said: '' };
  for (const a of alts || []) { const r = align(ref, norm(a)); if (r.score > best.score) best = { ...r, said: a }; }
  return best;
}
const STOP = new Set('the a an to of is are i you it that this and or in on at for with my your me do does did be was what how can could would will'.split(' '));
function meaningScore(en, alts) { const ref = norm(en).filter(w => !STOP.has(w)); if (!ref.length) return 0; let best = 0;
  for (const a of alts || []) { const h = new Set(norm(a)); best = Math.max(best, ref.filter(w => h.has(w) || h.has(w.replace(/s$/, ''))).length / ref.length); } return best; }
function impostors(id) { // three other lines from the same set, closest in length
  const me = L[+id - 1]; if (!me) return [];
  return L.map((r, i) => [i + 1, r]).filter(([i, r]) => i !== +id && r[2] === me[2]).sort((a, b) => Math.abs(a[1][1].length - me[1].length) - Math.abs(b[1][1].length - me[1].length)).slice(0, 3).map(x => String(x[0]));
}
function autoGrade(r) {
  if (!r || !r.heard) return { g: 'again', why: "I didn't hear anything." };
  const w = r.words, s = r.cmp && r.cmp.ok ? r.cmp.sound : null, on = r.onset;
  if (w != null && w < 0.6) return { g: 'again', why: 'Some of the words were missing or different.' };
  if (w == null && s != null && s < 45) return { g: 'again', why: "That didn't match the line closely enough." };
  if (w != null && w < 0.85) return { g: 'hard', why: 'Close. A word or two was off.' };
  if (on != null && on > 4000) return { g: 'hard', why: `Right words, but you started after ${(on / 1000).toFixed(1)} s. Aim for under 4.` };
  if (s != null && s < 55) return { g: 'hard', why: 'Right words. Now work on sounding closer to the native speaker.' };
  if ((on == null || on <= 2500) && (w == null || w >= 0.95) && (s == null || s >= 75)) return { g: 'easy', why: 'Quick, accurate and close to native.' };
  return { g: 'good', why: 'Got it.' };
}
async function analyse(id, res, mode) {
  const it = item(id), out = { heard: res && res.heard, onset: res && res.onset, text: res && res.text, alts: (res && res.alts) || [], pcm: res && res.pcm ? true : null };
  if (!res) return out;
  if (mode === 'meaning') { out.meaning = res.alts.length ? meaningScore(it.en, res.alts) : null; return out; }
  if (res.alts.length) { const w = wordScore(it.es, res.alts); out.words = w.score; out.hit = w.hit; out.said = w.said; }
  if (res.pcm && hasMp3(id)) { try {
    const ref = await refPrepared(id), others = impostors(id), imps = [];
    for (const o of others) { try { imps.push(await refPrepared(o)); } catch (e) { } }
    out.cmp = Speech.compare(ref, Speech.prepare(res.pcm), it.es.split(/\s+/), imps); } catch (e) { console.log(e); } }
  return out;
}

/* ================= views ================= */
function render() {
  document.querySelectorAll('#nav button').forEach(b => b.setAttribute('aria-current', b.dataset.v === view ? 'page' : 'false'));
  const m = $('main'); m.innerHTML = view === 'today' ? vToday() : view === 'gaps' ? vGaps() : view === 'progress' ? vProgress() : view === 'words' ? vWords() : vLibrary();
  if (view === 'library') libList(); if (view === 'progress') drawBaseline();
}
const nightLines = () => (st.night[addDays(today(), -1)] || []).filter(item);
function line(id) { const it = item(id); if (!it) return ''; const c = cards[id];
  const mine = linkIdx(id).filter(k => st.wl && st.wl[k]).sort((a, b) => rarity(b) - rarity(a)).slice(0, 4), lk = mine.length ? `<div class="small" style="color:var(--teal2)">Your words: ${mine.map(k => esc(WORDS[k][0])).join(', ')}</div>` : '';
  const tag = !c ? 'new' : learned(c) ? 'learned' : c.state === 'review' ? `next in ${c.ivl} d` : 'learning';
  return `<div class="row" style="padding:8px 0;border-top:1px solid var(--line)"><button data-a="say" data-id="${esc(id)}" aria-label="Play">▶</button><div style="flex:1"><b>${esc(it.es)}</b><div class="small mute">${esc(it.en)} · ${tag}</div>${lk}</div><button data-a="help" data-id="${esc(id)}">Help</button></div>`; }
function vToday() {
  const ids = ensureDay(), evening = new Date().getHours() >= 15, due = dueIds().filter(x => !ids.includes(x)), cs = currentSet(), ss = setStats(cs);
  const done = Object.values(logs).filter(l => l.date === today()).map(l => l.kind), cur = loadCur(), tonight = (st.night[today()] || []).length;
  $('sub').textContent = `Day ${st.start ? dayDiff(st.start, today()) + 1 : 1} · Week ${week()} · Set ${cs}: ${setName(cs)}`;
  return `${!SR_API ? '<div class="card" style="border-color:var(--bad)"><b>Open this in Chrome</b> for the microphone to check your words.</div>' : ''}
  ${cur ? `<div class="card" style="border-color:var(--gold)"><h3>Pick up where you left off</h3><p class="mute">${esc(cur.kind)} session · ${esc(cur.blocks[cur.bi]?.t || '')}</p><div class="row"><button class="gold" data-a="resume">Resume</button><button data-a="discard">Start over</button></div></div>` : ''}
  <div class="card"><h2>${evening ? 'Evening session' : 'Morning session'}</h2>
   <p class="mute">${evening ? "Do this close to bedtime. Sleep between sessions makes tomorrow's relearning faster." : "Starts by retesting last night's misses, then today's lines."}</p>
   <ol class="small" style="padding-left:20px;margin:8px 0 14px">${wSession().length ? `<li>Words you'll use today · ${st.len === 'short' ? 3 : 5} min</li>` : ''}${blocks(evening, st.len === 'short').filter(b => b.m).map(b => `<li>${esc(b.t)} · ${b.m} min</li>`).join('')}</ol>
   <div class="row"><button class="pri" data-a="start" data-k="${evening ? 'evening' : 'morning'}" style="flex:1">Start session (about ${st.len === 'short' ? '20' : '35'} min)</button><button data-a="len">${st.len === 'short' ? 'Use 35 min' : 'Use 20 min'}</button></div>
   <p class="small mute" style="margin-bottom:0">Today: ${done.includes('morning') ? 'morning ✓' : 'morning not yet'} · ${done.includes('evening') ? 'evening ✓' : 'evening not yet'} · ${due.length} reviews due</p>
   <p class="small" style="margin:6px 0 0"><button data-a="start" data-k="${evening ? 'morning' : 'evening'}" style="min-height:36px;padding:4px 12px">Run the ${evening ? 'morning' : 'evening'} version</button></p></div>
  <div class="card"><h3>Today's lines</h3>${st.day.gate ? `<p class="small" style="color:var(--bad)">${esc(st.day.gate)}</p>` : '<p class="small mute">Same lines morning and evening. Hard ones from yesterday stay on before new ones come in.</p>'}
   ${ids.map(line).join('') || '<p class="mute">No new lines today: reviews come first.</p>'}
   <div class="row" style="margin-top:10px"><button data-a="more" ${newGate().open ? '' : 'disabled'}>Add 3 more lines</button><span class="small mute">Daily limit this week: ${capNow()}.</span></div></div>
  <div class="card"><h3>Extra practice (optional)</h3>
   <div class="row"><button data-a="walk">Walk track</button><span class="small mute">Hands-free: English, a pause to answer, then the native Spanish twice. Keep the screen on.</span></div>
   ${tonight ? `<div class="row" style="margin-top:10px"><button data-a="night">Bedtime review (${tonight})</button><span class="small mute">Only today's misses, under 5 minutes.</span></div>` : ''}</div>
  <div class="card"><h3>Set ${cs}: ${esc(setName(cs))}</h3><div class="bar"><i style="width:${Math.round(ss.l / ss.t * 100)}%"></i></div><p class="small mute">${ss.l} of ${ss.t} learned · ${ss.a} in progress. Learned = graduated to spaced reviews and said in under 4 seconds on two different days.</p></div>`;
}
function vGaps() {
  const g = Object.values(gaps).sort((a, b) => a.at < b.at ? 1 : -1);
  return `<div class="card"><h2>Gaps</h2><p class="mute">Things you wanted to say or understand but couldn't. Once a gap has Spanish, it goes into tomorrow's lines before anything new.</p>
  <form id="gapf"><label class="small" for="gEn">What I wanted to say (English)</label><input id="gEn" required>
  <label class="small" for="gEs">Spanish (ask your evening partner, then type it here)</label><input id="gEs">
  <button class="pri" type="submit" style="margin-top:10px">Save gap</button></form></div>
  ${g.length ? g.map(x => `<div class="card"><div class="row"><div style="flex:1"><b>${esc(x.es || 'Spanish needed')}</b><div class="small mute">${esc(x.en)}</div><div class="small mute">${x.used ? 'Used in conversation ✓' : cards[x.id] ? 'In practice' : x.es ? 'Queued for tomorrow' : 'Add the Spanish to queue it'}</div></div>
   ${x.es ? `<button data-a="say" data-id="${esc(x.id)}" aria-label="Play">▶</button>` : `<button data-a="gedit" data-id="${esc(x.id)}">Add Spanish</button>`}
   ${x.es && !x.used ? `<button data-a="used" data-id="${esc(x.id)}">Used it</button>` : ''}<button data-a="gdel" data-id="${esc(x.id)}" aria-label="Delete">✕</button></div></div>`).join('') : '<p class="mute">No gaps yet. The speaking and listening steps add them.</p>'}`;
}
function vProgress() {
  const all = Object.values(logs), c = Object.values(cards), lr = c.filter(learned).length, act = c.length - lr, wk = all.filter(l => dayDiff(l.date, today()) < 7);
  const used = Object.values(gaps).filter(g => g.used).length, qs = all.reduce((a, l) => a + (l.q || 0), 0), rec = all.filter(l => l.rec).length;
  const snd = c.filter(x => x.bestSound != null), avgS = snd.length ? Math.round(snd.reduce((a, x) => a + x.bestSound, 0) / snd.length) : null;
  const W = {}, CW = {}; all.forEach(l => { const w = win(l.hour); W[w] = W[w] || [0, 0]; W[w][0] += l.fast || 0; W[w][1] += (l.fast || 0) + (l.slow || 0) + (l.miss || 0); Object.entries(l.cw || {}).forEach(([k, v]) => { CW[k] = CW[k] || [0, 0]; CW[k][0] += v[0]; CW[k][1] += v[1]; }); });
  const bars = (M, lbl) => { const rows = WIN.map(w => [w[0], M[w[0]] || [0, 0]]).filter(r => r[1][1]); if (!rows.length) return `<p class="small mute">${lbl}</p>`;
    const best = rows.filter(r => r[1][1] >= 15).sort((a, b) => b[1][0] / b[1][1] - a[1][0] / a[1][1])[0];
    return `<div class="wins">${rows.map(([w, [o, t]]) => `<div><span class="small">${w}</span><div class="bar"><i style="width:${Math.round(o / t * 100)}%;${best && best[0] === w ? 'background:var(--gold)' : ''}"></i></div><span class="small mute">${Math.round(o / t * 100)}% of ${t}</span></div>`).join('')}</div>${best ? `<p class="small"><b>Best so far: ${best[0]}.</b></p>` : '<p class="small mute">Needs 15+ cards in a time slot before naming a winner.</p>'}`; };
  const ax = wk.filter(l => l.ax0 != null && l.ax1 != null), avg = k => ax.length ? (ax.reduce((a, l) => a + l[k], 0) / ax.length).toFixed(1) : '–';
  const LAD = ['Read a prepared answer aloud alone', 'Say it from three keyword cues', 'Record one minute without restarting', 'Answer predictable questions within 5 seconds', 'Handle one surprise follow-up with a repair phrase', 'Five-minute talk with a patient speaker', 'Ten-minute talk with little preparation'];
  return `<div class="card"><h2>Evidence, not points</h2><div class="row" style="gap:22px">
   ${[[lr, 'lines learned'], [act, 'in progress'], [avgS ?? '–', 'avg accent score'], [wk.length, 'sessions this week'], [qs, 'questions you asked'], [rec, 'times you recovered in Spanish'], [used, 'gaps used for real']].map(([n, t]) => `<div><div class="big">${n}</div><div class="small mute">${t}</div></div>`).join('')}</div></div>
  <div class="card"><h3>Day 1 baseline</h3><div id="base"><p class="small mute">${st.baseline ? 'Recorded ' + esc(st.baseline) : 'Your first morning session records it.'}</p></div></div>
  <div class="card"><h3>Best time of day for you</h3><p class="small mute">Quick recall (under 4 seconds) by when you practiced.</p>${bars(W, 'Shows up after your first sessions.')}
   <h3 style="margin-top:14px">What sticks until next time</h3><p class="small mute">When a line was last practiced in each slot, how often it was right at its next review.</p>${bars(CW, 'Shows up once lines come back for review.')}</div>
  <div class="card"><h3>Nerves</h3><p>Last 7 days: <b>${avg('ax0')}</b> before speaking → <b>${avg('ax1')}</b> after (0–10).</p>
   <h3>Speaking ladder</h3><p class="small mute">Tap the highest step you can do now.</p>
   ${LAD.map((t, i) => `<button data-a="lad" data-n="${i + 1}" style="display:block;width:100%;text-align:left;margin:6px 0;${st.ladder === i + 1 ? 'border:2px solid var(--gold)' : ''}">${i + 1}. ${t}${st.ladder === i + 1 ? ' ← you' : ''}</button>`).join('')}</div>
  <div class="card"><h3>All ${SETS.length} sets</h3>${SETS.map((n, i) => { const s = setStats(i + 1); return `<div style="margin:8px 0"><div class="small">${i + 1}. ${esc(n)} <span class="mute">${s.l}/${s.t}</span></div><div class="bar"><i style="width:${s.l / s.t * 100}%"></i></div></div>`; }).join('')}</div>
  <div class="card"><h3>Settings</h3><label class="small" for="cap">New lines per day</label><select id="cap">${[0, 3, 4, 5, 6, 8].map(n => `<option value="${n}" ${st.cap === n ? 'selected' : ''}>${n || 'Automatic (6, then 5, then 4)'}</option>`).join('')}</select>
   <label class="row" style="margin-top:12px"><input type="checkbox" id="auto" ${st.auto ? 'checked' : ''} style="width:24px;height:24px"> Auto-listen: the mic opens by itself when it's your turn</label>
   <h3 style="margin-top:16px">Start sentences over</h3><p class="small mute">Clears your sentence progress and begins again with the easiest, most common ones. Your words, gaps and session history stay.</p>
   ${askRestart ? '<div class="row"><button class="gold" data-a="restart-yes">Yes, start over</button><button data-a="restart-no">Cancel</button></div>' : `<div class="row"><button data-a="restart">Start over</button>${hasUndo() ? '<button data-a="restart-undo">Undo last start over</button>' : ''}</div>`}
   <h3 style="margin-top:16px">Backup</h3><p class="small mute">Your progress lives on this phone. Save a backup now and then.</p>
   <div class="row"><button data-a="export">Save backup file</button><label class="small" for="imp" style="display:inline-flex;align-items:center;gap:8px"><span>Restore:</span><input type="file" id="imp" accept="application/json" style="width:auto"></label></div></div>`;
}
async function drawBaseline() { const b = await IDB.get('baseline').catch(() => null); const el = $('base'); if (!el || !b) return;
  const u = URL.createObjectURL(b.blob); el.innerHTML = `<p class="small mute">Recorded ${esc(b.date)}. Compare it at Day 30.</p><audio controls src="${u}" style="width:100%"></audio>`; }
function vLibrary() { return `<div class="card"><h2>Library</h2><p class="small mute">All ${L.length} sentences, easiest and most common first. Lines 1,001+ use your phone's Spanish voice. Tap ▶ to hear one, or add it to today.</p><div class="row"><input id="q" placeholder="Search English or Spanish" style="flex:2"><select id="fs" style="flex:1"><option value="0">All sets</option>${SETS.map((n, i) => `<option value="${i + 1}">${i + 1}. ${esc(n)}</option>`).join('')}</select></div></div><div class="card lib"><ul id="lib"></ul></div>`; }
function libList() { const q = ($('q')?.value || '').toLowerCase(), fs = +($('fs')?.value || 0), out = [];
  for (const id of ORD) { if (out.length >= 60) break; const r = L[id - 1]; if (fs && r[2] !== fs) continue; if (q && !(r[0].toLowerCase().includes(q) || r[1].toLowerCase().includes(q))) continue; out.push(id); }
  const day = st.day?.ids || [];
  $('lib').innerHTML = out.map(id => { const r = L[id - 1], c = cards[id]; return `<li><button data-a="say" data-id="${id}" aria-label="Play">▶</button><div style="flex:1"><b>${esc(r[1])}</b><div class="small mute">${esc(r[0])} · set ${r[2]} · ${c ? (learned(c) ? 'learned' : 'in progress') : 'new'}</div></div>${!c && !day.includes(String(id)) ? `<button data-a="addl" data-id="${id}">Add</button>` : ''}</li>`; }).join('') || '<li class="mute">No matches.</li>'; }


/* ================= top 200 words (Leitner spaced repetition) ================= */
// st.wl[i] = { b: box 1-5, due: date }. Box intervals in days. Box 4+ counts as known.
const WBOX = [0, 1, 3, 7, 16, 35];
const wlearn = () => (st.wl = st.wl || {});
const wKnown = () => Object.values(wlearn()).filter(x => x.b >= 4).length;
const wDue = () => Object.entries(wlearn()).filter(([, x]) => x.due <= today()).map(([i]) => +i);
const wNext = n => { const wl = wlearn(), o = [...todayWords().keys()].filter(k => WORDS[k] && !wl[k]).sort((a, b) => rarity(b) - rarity(a)).slice(0, n); for (let i = 0; i < WORDS.length && o.length < n; i++) if (!wl[i] && !o.includes(i)) o.push(i); return o; };
const wSay = (t, slow) => speakTTS(t.replace(/ \/ /g, ', '), 'es', slow);
let WD = null; // drill state
function vWords() {
  const wl = wlearn(), seen = Object.keys(wl).length, due = wDue().length, known = wKnown(), nxt = wNext(10);
  const dot = i => { const x = wl[i]; return !x ? 'var(--line)' : x.b >= 4 ? 'var(--ok)' : x.due <= today() ? 'var(--gold)' : 'var(--teal2)'; };
  return `<div class="card"><h2>Top 200 words</h2><p class="mute">These words make up roughly half of everyday Spanish. Learn 10 at a time: hear each one, then try to say it from the English before you look. Missed words come back in the same session; known words come back on a growing schedule (1, 3, 7, 16, then 35 days).</p>
   <div class="bar"><i style="width:${known / 2}%"></i></div><p class="small mute">${known} of 200 known · ${seen - known} learning · ${due} due for review</p>
   <div class="row"><button class="pri" data-w="review" ${due ? '' : 'disabled'} style="flex:1">Review ${due} due</button><button class="gold" data-w="learn" ${nxt.length ? '' : 'disabled'} style="flex:1">Learn ${nxt.length} new words</button></div>
   <div class="row" style="margin-top:10px"><button data-w="quiz" ${seen >= 4 ? '' : 'disabled'}>Quick quiz: hear it, pick the meaning</button></div>
   <p class="small mute" style="margin-bottom:0">Best rhythm: reviews first, then 10 new words, most days. Skip new words on days the review pile is over 30.</p></div>
  <div class="card lib"><h3>All 200, most common first</h3><p class="small mute">Grey = not started · teal = learning · gold = due · green = known</p><ul>${WORDS.map((w, i) => `<li><span style="width:12px;height:12px;border-radius:50%;background:${dot(i)};flex:none"></span><span class="small mute" style="width:2.2em">${i + 1}</span><div style="flex:1"><b>${esc(w[0])}</b> <span class="small mute">${esc(w[1])}</span></div><button data-w="hear" data-i="${i}" aria-label="Play">▶</button></li>`).join('')}</ul></div>`;
}
/* word step at the start of a session: due words, then a few new ones from today's sentences (once a day) */
const newToday = () => st.wnew && st.wnew.date === today() ? st.wnew.n : 0;
function wSession() {
  const short = st.len === 'short', due = shuffle(wDue()).slice(0, short ? 6 : 10), quota = Math.max(0, (short ? 3 : 5) - newToday()), nw = wDue().length > 30 ? [] : wNext(quota);
  return [...due.map(i => ({ i, t: 'recall' })), ...nw.map(i => ({ i, t: 'intro' })), ...shuffle(nw).map(i => ({ i, t: 'recall' }))];
}
function begin(kind) { ensureDay(); if (kind !== 'night' && wSession().length) { wStart('session'); WD.then = kind; wDraw(false); } else start(kind); }
function wStart(kind) {
  let q;
  if (kind === 'session') q = wSession();
  else if (kind === 'learn') q = wNext(10).flatMap(i => [{ i, t: 'intro' }]).concat(shuffle(wNext(10)).map(i => ({ i, t: 'recall' })));
  else if (kind === 'review') q = shuffle(wDue()).slice(0, 40).map(i => ({ i, t: 'recall' }));
  else q = shuffle(Object.keys(wlearn()).map(Number)).slice(0, 10).map(i => ({ i, t: 'pick' }));
  if (!q.length) return; WD = { kind, q, k: 0, ok: 0, miss: 0, rev: false, picked: null, opts: null };
  $('modal').classList.add('on'); $('modal').dataset.id = ''; wDraw(true);
}
function wDraw(auto) {
  const c = WD.q[WD.k]; if (!c) return wDone(); const w = WORDS[c.i], n = `${WD.k + 1} / ${WD.q.length}`;
  const ex = `<div class="row" style="margin-top:6px"><button data-w="hear-ex" data-i="${c.i}" aria-label="Play example">▶</button><div style="flex:1"><b>${esc(w[2])}</b><div class="small mute">${esc(w[3])}</div></div></div>`;
  const nat = w[4] && item(w[4]) ? `<div class="row" style="margin-top:6px"><button data-a="say" data-id="${w[4]}" aria-label="Play native line">▶</button><div style="flex:1"><span class="small mute">In your sentences (native voice):</span><br><b>${esc(item(w[4]).es)}</b><div class="small mute">${esc(item(w[4]).en)}</div></div></div>` : '';
  const tl = todayWords().get(c.i), inToday = tl && item(tl) ? `<div class="row" style="margin-top:6px"><button data-a="say" data-id="${tl}" aria-label="Play today's sentence">▶</button><div style="flex:1"><span class="small mute">In today's sentences:</span><br><b>${esc(item(tl).es)}</b><div class="small mute">${esc(item(tl).en)}</div></div></div>` : '';
  let body;
  if (c.t === 'intro') body = `<p class="small mute">New word · ${n}</p><p class="big" style="color:var(--teal2);margin:4px 0">${esc(w[0])}</p><p style="margin:0 0 8px">${esc(w[1])}</p>
     <div class="row"><button data-w="hear" data-i="${c.i}">▶ Hear it</button><button data-w="slow" data-i="${c.i}">▶ Slow</button></div>${ex}${inToday || nat}
     <p class="small mute">Say it out loud twice. Then picture yourself using the example.</p><button class="pri" data-w="next" style="width:100%">Next</button>`;
  else if (c.t === 'recall') body = `<p class="small mute">${WD.kind === 'learn' ? 'Now from memory' : 'Review'} · ${n}</p><p class="big" style="margin:4px 0">${esc(w[1])}</p>
     ${WD.rev ? `<p class="big" style="color:var(--teal2);margin:4px 0">${esc(w[0])}</p><div class="row"><button data-w="hear" data-i="${c.i}">▶ Hear it</button></div>${ex}${inToday || nat}
       <div class="row" style="margin-top:12px"><button data-w="miss" class="g-again" style="flex:1">Missed it</button><button data-w="got" class="pri" style="flex:1">Got it</button></div>`
     : `<p class="mute">Say the Spanish out loud before you look.</p><button class="gold" data-w="show" style="width:100%">Show me</button>`}`;
  else { if (!WD.opts) WD.opts = shuffle([c.i, ...shuffle(WORDS.map((_, j) => j).filter(j => j !== c.i)).slice(0, 3)]);
    body = `<p class="small mute">Quick quiz · ${n}</p><p class="big" style="color:var(--teal2);margin:4px 0">${esc(w[0])}</p><button data-w="hear" data-i="${c.i}">▶ Hear it</button>
     <div style="display:grid;gap:8px;margin-top:12px">${WD.opts.map(j => `<button data-w="pick" data-i="${j}" style="text-align:left;${WD.picked == null ? '' : j === c.i ? 'border:2px solid var(--ok)' : j === WD.picked ? 'border:2px solid var(--bad)' : ''}" ${WD.picked == null ? '' : 'disabled'}>${esc(WORDS[j][1])}</button>`).join('')}</div>
     ${WD.picked != null ? `${ex}<button class="pri" data-w="next" style="width:100%;margin-top:10px">Next</button>` : ''}`; }
  $('mbody').innerHTML = `<div class="row" style="justify-content:space-between"><h3 style="margin:0">${WD.then ? 'First, your words' : 'Top 200 words'}</h3><div class="row">${WD.then ? '<button data-w="go">Skip</button>' : ''}<button data-w="close">Close</button></div></div>${body}`;
  if (auto && (c.t !== 'recall' || WD.rev)) wSay(w[0]);
}
function wGrade(ok) { const c = WD.q[WD.k], wl = wlearn(), x = wl[c.i] || { b: 0, due: today() };
  if (ok) { if (!x.missedToday || x.missedToday !== today()) x.b = Math.min(5, x.b + 1); x.due = addDays(today(), WBOX[Math.max(1, x.b)]); WD.ok++; }
  else { x.b = 1; x.missedToday = today(); x.due = today(); WD.miss++; WD.q.splice(Math.min(WD.k + 4, WD.q.length), 0, { i: c.i, t: 'recall' }); }
  wl[c.i] = x; save(); wAdv(); }
function wAdv() { WD.k++; WD.rev = false; WD.picked = null; WD.opts = null; wDraw(true); }
function wDone() {
  if (WD.then) { $('mbody').innerHTML = `<h3>Words done</h3><p class="mute">Now use them in today's sentences.</p><button class="pri" data-w="go" style="width:100%">Go to sentences</button>`; return; }
  $('mbody').innerHTML = `<div class="row" style="justify-content:space-between"><h3 style="margin:0">Done</h3><button data-w="close">Close</button></div>
  <p class="big">${WD.ok} right${WD.miss ? ` · ${WD.miss} to practice` : ''}</p><p class="mute">${WD.kind === 'learn' ? "These come back tomorrow. Try to use one of them out loud today." : 'Nice. Missed words come back tomorrow.'}</p><button class="pri" data-w="close" style="width:100%">Back to words</button>`; }
function wClick(t) { const a = t.dataset.w, i = +t.dataset.i;
  if (a === 'learn' || a === 'review' || a === 'quiz') wStart(a);
  if (a === 'hear') wSay(WORDS[i][0]); if (a === 'slow') wSay(WORDS[i][0], true); if (a === 'hear-ex') wSay(WORDS[i][2]);
  if (a === 'go' && WD && WD.then) { const k = WD.then; stopAudio(); WD = null; $('modal').classList.remove('on'); start(k); return; }
  if (!WD && a !== 'close') return;
  if (a === 'close') { stopAudio(); WD = null; $('modal').classList.remove('on'); if (view === 'words') render(); }
  if (a === 'next') { const c = WD.q[WD.k]; if (c.t === 'intro') { const wl = wlearn(); if (!wl[c.i]) { wl[c.i] = { b: 0, due: today() }; st.wnew = { date: today(), n: newToday() + 1 }; save(); } } wAdv(); }
  if (a === 'show') { WD.rev = true; wDraw(true); }
  if (a === 'got') wGrade(true); if (a === 'miss') wGrade(false);
  if (a === 'pick' && WD.picked == null) { const c = WD.q[WD.k]; WD.picked = i; if (i === c.i) WD.ok++; else { WD.miss++; const x = wlearn()[c.i]; if (x) { x.b = 1; x.due = today(); save(); } } wDraw(false); wSay(WORDS[c.i][0]); }
}

/* ================= session player ================= */
function blocks(evening, short) { const f = short ? .5 : 1; return [
  { k: 'warm', t: evening ? 'Warm-up: five you know' : "Warm-up: last night's misses", m: Math.max(2, Math.round(3 * f)) },
  { k: 'ax0', t: 'How nervous are you?', m: 0 },
  { k: 'rep', t: 'Listen and repeat', m: Math.round(8 * f) },
  { k: 'mean', t: 'Hear it, say the meaning', m: Math.round(5 * f) },
  { k: 'recall', t: 'English to spoken Spanish', m: Math.round(7 * f) },
  { k: 'speak', t: evening ? 'Conversation partner' : 'Speak without a script', m: Math.round(5 * f) },
  { k: 'clip', t: 'Real Spanish clip', m: Math.round(5 * f) },
  { k: 'ax1', t: 'How nervous now?', m: 0 }, { k: 'done', t: 'Done', m: 0 }]; }
function loadCur() { try { const c = JSON.parse(localStorage.getItem(LS + '-cur') || 'null'); return c && c.date === today() ? c : null; } catch (e) { return null; } }
function saveCur() { try { P ? localStorage.setItem(LS + '-cur', JSON.stringify({ ...P, res: null })) : localStorage.removeItem(LS + '-cur'); } catch (e) { } }
function start(kind) {
  const ids = ensureDay(), evening = kind === 'evening', night = kind === 'night', known = Object.keys(cards).filter(id => cards[id].state === 'review' && item(id));
  let warm = evening ? known : nightLines(); if (!evening && warm.length < 5) warm = [...warm, ...known.filter(id => !warm.includes(id))];
  warm = shuffle(warm).slice(0, 5); if (!warm.length) warm = ids.slice(0, 5);
  const rev = dueIds().filter(x => !ids.includes(x)), learnNow = Object.keys(cards).filter(id => (cards[id].state === 'learn' || cards[id].state === 'relearn') && item(id) && !ids.includes(id));
  P = { date: today(), kind, startedAt: Date.now(), hour: new Date().getHours(),
    blocks: night ? [{ k: 'recall', t: 'Bedtime review', m: 5 }, { k: 'done', t: 'Done', m: 0 }] : blocks(evening, st.len === 'short'), bi: 0, qi: 0,
    q: { warm, rep: shuffle(ids), mean: shuffle([...ids, ...rev.slice(0, 6)]),
      recall: night ? shuffle(st.night[today()] || []) : [...new Set([...(evening ? [] : nightLines()), ...learnNow, ...shuffle(ids), ...rev])] },
    ctx: { fast: 0, slow: 0, miss: 0, cw: {}, q: 0, rec: false, detail: '', ax0: null, ax1: null }, bStart: Date.now(), t0: 0, tries: 0, res: null, grade: null };
  saveCur(); $('player').classList.add('on'); showBlock();
}
const blk = () => P.blocks[P.bi];
function curId() { const b = blk(); return P.q[b.k]?.[P.qi]; }
function showBlock() { P.qi = 0; P.bStart = Date.now(); reset(); saveCur(); drawP(); cue(); }
function reset() { P.res = null; P.grade = null; P.tries = 0; P.rev = false; P.t0 = Date.now(); }
async function cue() { // what happens automatically when a card appears
  const b = blk(), id = curId(); if (!id) return;
  if (b.k === 'rep') { await play(id); if (st.auto && P && curId() === id && blk() === b) go(); }
  else if (b.k === 'mean') { await play(id); P.t0 = Date.now(); if (st.auto && P && curId() === id && blk() === b) go(); }
  else if (b.k === 'recall') { P.t0 = Date.now(); if (st.auto && SR_API) go(); }
}
function nextCard() { // Anki-style: learning cards whose step has come due jump the line
  const b = blk(), q = P.q[b.k]; reset();
  if (b.k === 'recall') { const now = Date.now(), rest = q.slice(P.qi + 1), ready = rest.findIndex(id => cards[id] && cards[id].dueAt && cards[id].dueAt <= now && (cards[id].state === 'learn' || cards[id].state === 'relearn'));
    if (ready > 0) { const [x] = rest.splice(ready, 1); rest.unshift(x); q.splice(P.qi + 1, rest.length, ...rest); } }
  P.qi++; saveCur(); drawP(); cue();
}
function nextBlock() { stopAudio(); Mic.cancel && Mic.cancel(); P.bi++; if (P.bi >= P.blocks.length) { closeP(); return; } if (blk().k === 'done') finish(); showBlock(); }
function closeP() { stopAudio(); Mic.cancel && Mic.cancel(); clearInterval(clock); P = null; saveCur(); $('player').classList.remove('on'); Mic.close(); render(); }
function finish() { const id = P.date + '-' + P.startedAt; logs[id] = { k: id, date: P.date, hour: P.hour, kind: P.kind, mins: Math.round((Date.now() - P.startedAt) / 60000), ...P.ctx }; save(); }

/* --- the mic action --- */
async function go() {
  if (!P || Mic.busy) return; const b = blk(), id = curId(); if (!id) return;
  stopAudio(); P.listening = true; drawP();
  let res;
  try { res = b.k === 'rep' ? await Mic.listen({ since: P.t0, onLevel: v => { const l = $('lvl'); if (l) l.style.width = Math.round(v * 100) + '%'; } })
    : await Mic.listenSR({ lang: b.k === 'mean' ? 'en-US' : 'es-MX', since: P.t0 }); }
  catch (e) { P.listening = false; drawP(); toast(e && e.name === 'NotAllowedError' ? 'Microphone blocked. Allow it in Chrome: tap the lock icon by the address, then Permissions.' : 'Could not use the microphone.', 5000); return; }
  if (!P || curId() !== id) return; P.listening = false;
  if (!res) { drawP(); return; }
  P.tries++; P.res = await analyse(id, res, b.k === 'mean' ? 'meaning' : 'say');
  if (b.k === 'recall') { const a = autoGrade(P.res); P.grade = a.g; P.why = a.why; P.rev = true; }
  if (b.k === 'mean') P.rev = true;
  drawP(); if (b.k === 'recall' || b.k === 'mean') { await wait(250); play(id); }
}
function commitGrade(g) { const id = curId(); if (g === 'again' || g === 'hard') wordsFromMiss(id, P.res); schedule(id, g, { onset: P.res && P.res.onset, sound: P.res && P.res.cmp && P.res.cmp.ok ? P.res.cmp.sound : null }, P.ctx);
  if (g === 'again') { const q = P.q.recall; q.splice(Math.min(q.length, P.qi + 4), 0, id); } // ~1 min step
  else if (g === 'hard' && cards[id].state !== 'review') { const q = P.q.recall; q.splice(Math.min(q.length, P.qi + 9), 0, id); } // ~10 min step
  nextCard(); }

/* --- rendering the player --- */
const MIC_SVG = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 15a3 3 0 0 0 3-3V6a3 3 0 1 0-6 0v6a3 3 0 0 0 3 3zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.92V21h2v-2.08A7 7 0 0 0 19 12h-2z"/></svg>';
function feedback(id, r) {
  const it = item(id), words = it.es.split(/\s+/), cmp = r.cmp && r.cmp.ok ? r.cmp : null;
  const cls = i => { const said = r.hit ? r.hit[Math.min(i, r.hit.length - 1)] : null, pw = cmp ? cmp.perWord[i] : null;
    if (said === false) return 'w-bad'; if (pw != null && pw < 45) return 'w-bad'; if (pw != null && pw < 65) return 'w-meh'; return said || pw != null ? 'w-ok' : ''; };
  const S = (v, t) => `<div><b>${v == null ? '–' : v}</b><span class="small">${t}</span></div>`;
  return `<div class="words" aria-label="Your words">${words.map((w, i) => `<span class="${cls(i)}" data-w="${esc(w)}">${esc(w)}</span>`).join(' ')}</div>
   <p class="small mute">${r.said ? 'Heard: “' + esc(r.said) + '”' : r.pcm === null && !r.alts?.length ? '' : r.heard ? '' : "Didn't hear you."} ${r.onset != null ? '· started after ' + (r.onset / 1000).toFixed(1) + ' s' : ''}</p>
   ${r.words != null || cmp ? `<div class="scores">${r.words != null ? S(Math.round(r.words * 100), 'words') : ''}${cmp ? S(cmp.sound, 'accent') : ''}</div>` : ''}
   ${cmp ? `<p><b>${cmp.sound >= 80 ? 'Sounds native-like.' : cmp.sound >= 60 ? 'Clear, with a little accent.' : cmp.sound >= 40 ? 'Understandable. Copy the native speaker more closely.' : 'Play it again and copy the sounds and rhythm closely.'}</b></p>` : ''}
   ${cmp ? '<p class="small mute">Words in red or yellow sounded furthest from the native speaker. Tap one to hear it slowly.</p>' : ''}`;
}
function drawPitch() { const cv = $('pc'), r = P && P.res; if (!cv || !r || !r.cmp || !r.cmp.ok) return; const w = cv.clientWidth, h = 90; cv.width = w * 2; cv.height = h * 2; const g = cv.getContext('2d'); g.scale(2, 2);
  const pts = r.cmp.curve, n = pts.length; const y = v => h / 2 - v * 3.5;
  [[2, '#0d5c63'], [1, '#f2a900']].forEach(([k, col]) => { g.strokeStyle = col; g.lineWidth = 3; g.beginPath(); let on = false;
    pts.forEach((p, i) => { const v = p[k]; if (v == null) { on = false; return; } const x = i / (n - 1) * w; on ? g.lineTo(x, y(v)) : g.moveTo(x, y(v)); on = true; }); g.stroke(); }); }
function drawP() {
  if (!P) return; const b = blk(), shown = P.blocks.filter(x => x.m), id = curId(), it = item(id), q = P.q[b.k] || [], r = P.res;
  const counter = q.length ? `<p class="small mute">${Math.min(P.qi + 1, q.length)} of ${q.length}</p>` : '';
  let body = '', mic = false;
  if (b.k === 'warm') body = `<h2>Say each one aloud, slowly</h2><p class="mute">Start with a win.${P.kind === 'morning' ? " These are lines you missed last night. Sleep usually makes them come back faster." : ''}</p>${q.map(line).join('')}<button class="pri" data-p="next" style="width:100%;margin-top:14px">Done, next step</button>`;
  else if (b.k === 'ax0' || b.k === 'ax1') body = `<h2>${b.k === 'ax0' ? 'Before you speak' : 'After speaking'}: how nervous? (0–10)</h2><p class="mute">Nerves are expected. The goal is to keep talking anyway.</p><div class="chips">${[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(n => `<button data-p="ax" data-n="${n}">${n}</button>`).join('')}</div><button data-p="next" style="margin-top:14px">Skip</button>`;
  else if (b.k === 'rep') { mic = !!it; body = it ? `${counter}<div style="text-align:center"><div class="row" style="justify-content:center"><button class="play" data-p="play" aria-label="Play">▶</button><button data-p="slow">Slow</button><button data-p="help">Help</button></div>
    <p class="mute">Listen, then press the mic and copy it: same sounds, same melody.</p>
    ${r ? feedback(id, r) : `<p class="big">${P.rev ? esc(it.es) : ''}</p>${P.rev ? `<p class="mute">${esc(it.en)}</p>` : '<button data-p="show">Show text</button>'}`}
    ${r && r.cmp && r.cmp.ok && r.cmp.sound < 70 && P.tries < 3 ? '<p class="small"><b>Try once more:</b> play it, then copy the rhythm.</p>' : ''}
    <button class="pri" data-p="adv" style="width:100%;margin-top:14px">${r ? 'Next line' : 'Skip this one'}</button></div>` : empty(); }
  else if (b.k === 'mean') { mic = !!it && !P.rev; body = it ? `${counter}<div style="text-align:center"><button class="play" data-p="play" aria-label="Play">▶</button><p class="mute">No text. Press the mic and say what it means in English.</p>
    ${P.rev ? `<p class="big">${esc(it.en)}</p><p class="mute">${esc(it.es)}</p>${r && r.meaning != null ? `<p>${r.meaning >= 0.5 ? '✓ Sounds like you got it' : 'Not quite'}${r.said || (r.alts && r.alts[0]) ? ' · you said “' + esc(r.alts[0]) + '”' : ''}</p>` : ''}
      <div class="row" style="justify-content:center"><button class="pri" data-p="adv">I had it</button><button data-p="miss2">I missed it</button></div>`
     : `<div class="row" style="justify-content:center"><button data-p="slow">Slow</button><button data-p="show">Just show me</button></div>`}</div>` : empty(); }
  else if (b.k === 'recall') { mic = !!it && !P.rev; body = it ? `${counter}<div style="text-align:center"><p class="mute">Say it in Spanish. The mic times you: under 4 seconds counts as quick.</p><p class="big">${esc(it.en)}</p>
    ${P.rev ? `${r ? feedback(id, r) : `<p class="big" style="color:var(--teal2)">${esc(it.es)}</p>`}${r ? `<p class="small mute">Answer: <b>${esc(it.es)}</b></p>` : ''}
      ${P.why ? `<p><b>${esc(P.why)}</b></p>` : ''}<p class="small mute">Grade (tap another if the mic got it wrong):</p>
      <div class="grades">${['again', 'hard', 'good', 'easy'].map(g => `<button class="g-${g} ${P.grade === g ? 'sel' : ''}" data-p="grade" data-g="${g}">${g[0].toUpperCase() + g.slice(1)}<br><span class="small mute">${nextIvl(id, g)}</span></button>`).join('')}</div>
      <div class="row" style="justify-content:center;margin-top:10px"><button data-p="play">▶ Native</button><button data-p="help">Help</button>${P.grade ? `<button class="pri" data-p="commit">Next</button>` : ''}</div>`
     : `<p class="timer" id="lat" style="color:var(--mute)">0.0 s</p><div class="row" style="justify-content:center"><button data-p="idk">I don't know</button><button data-p="show">Show answer</button></div>`}</div>` : empty(); }
  else if (b.k === 'speak') { const lines = (st.day?.ids || []).map(item).filter(Boolean);
    body = P.kind === 'evening' ? `<h2>Talk with a partner, 5 minutes</h2><p>Copy the prompt, open Claude (voice mode), paste, and talk. Ask at least one question back. Stuck? Stay in Spanish: <b>Dame un segundo para pensar.</b></p>
      <div class="row"><button class="gold" data-p="copy" style="flex:1">Copy partner prompt</button><a href="https://claude.ai/new" target="_blank" rel="noopener"><button>Open Claude</button></a></div><p class="small mute" id="cpd"></p>${tally()}`
    : `<h2>Talk for one minute, no script</h2><p>Play both people in a short exchange using today's lines, then again with one detail changed. Don't restart for mistakes.</p>
      ${!st.baseline ? '<div class="card" style="border-color:var(--gold)"><b>This is your Day 1 baseline.</b> It saves the first 60 seconds and keeps it for your Day 30 comparison.</div>' : ''}
      <div class="row"><button class="gold" data-p="recone" id="recbtn" style="flex:1">${P.recording ? 'Stop recording' : 'Record one minute'}</button></div><p class="small mute" id="recmsg"></p>
      <p class="small mute">Topic: ${esc(setName(currentSet()))}. Lines: ${lines.map(x => esc(x.es)).join(' · ')}</p>${tally()}`; }
  else if (b.k === 'clip') body = `<h2>Real Spanish, 5 minutes</h2><ol><li>Watch once with no captions.</li><li>Replay 30 seconds with Spanish captions.</li><li>Watch that part again with no text.</li></ol>
    <div class="row">${(st.links || []).map(l => `<a href="${esc(l.u)}" target="_blank" rel="noopener"><button>${esc(l.n)}</button></a>`).join('')}<a href="https://www.youtube.com/results?search_query=spanish+comprehensible+input+beginner" target="_blank" rel="noopener"><button>Find a clip on YouTube</button></a></div>
    <details style="margin:10px 0"><summary>Save a channel or video</summary><input id="ln" placeholder="Name" style="margin:6px 0"><input id="lu" placeholder="https://www.youtube.com/…"><button data-p="link" style="margin-top:6px">Save link</button></details>
    <label class="small" for="det">One thing I understood</label><input id="det" value="${esc(P.ctx.detail)}"><label class="small" for="cg">Something I wanted to say but couldn't</label><input id="cg"><button class="pri" data-p="clipdone" style="width:100%;margin-top:12px">Next</button>`;
  else if (b.k === 'done') { const c = P.ctx; body = `<h2>Session done</h2><div class="row" style="gap:22px">${[[c.fast, 'quick'], [c.slow, 'slow or hard'], [c.miss, 'again'], [c.q, 'questions asked']].map(([n, t]) => `<div><div class="big">${n}</div><div class="small mute">${t}</div></div>`).join('')}</div>
    <p class="mute">${P.kind === 'evening' || P.kind === 'night' ? "Now sleep on it. Tomorrow morning starts with tonight's misses." : 'The evening session uses the same lines in a different order.'}</p>
    <div class="card small"><b>Notebook line:</b><br>Date ${esc(P.date)} · Topic ${esc(setName(currentSet()))} · Quick starts ${c.fast}/${c.fast + c.slow + c.miss} · Recovered in Spanish? ${c.rec ? 'yes' : 'no'}<br>One detail I heard: ${esc(c.detail || '____')}</div><button class="pri" data-p="close" style="width:100%">Finish</button>`; }
  const left = Math.max(0, b.m * 60 - (Date.now() - P.bStart) / 1000);
  $('player').innerHTML = `<div class="ptop"><div class="wrap"><div class="row" style="justify-content:space-between"><div><div class="small">${esc(b.t)}</div>${b.m ? `<div class="timer" id="clk">${Math.floor(left / 60)}:${String(Math.floor(left % 60)).padStart(2, '0')}</div>` : ''}</div><div class="row"><button data-p="next">Skip step</button><button data-p="exit">Exit</button></div></div>
   <div class="dots">${shown.map(x => `<i class="${P.blocks.indexOf(x) <= P.bi ? 'on' : ''}"></i>`).join('')}</div></div></div><div class="wrap" style="padding-top:16px">${body}</div>
   ${mic ? `<button class="mic ${P.listening ? 'on' : ''}" data-p="mic" aria-label="${P.listening ? 'Listening. Tap to cancel' : 'Tap and speak'}">${MIC_SVG}<span>${P.listening ? 'Listening' : 'Speak'}</span></button><div style="position:fixed;left:0;right:0;bottom:calc(6px + env(safe-area-inset-bottom));z-index:11"><div class="lvl"><i id="lvl"></i></div></div>` : ''}`;
  drawPitch(); clearInterval(clock); clock = setInterval(tick, 200);
}
function empty() { return `<h2>All caught up for this step</h2><p class="mute">Nothing left here. Move on; there's no queue to clear.</p><button class="pri" data-p="next" style="width:100%">Next step</button>`; }
function tally() { const c = P.ctx; return `<div class="card"><div class="row"><span style="flex:1">Questions I asked</span><button data-p="q-" aria-label="Fewer">−</button><b>${c.q}</b><button data-p="q+" aria-label="More">+</button></div>
  <label class="row" style="margin-top:10px"><input type="checkbox" id="rec" ${c.rec ? 'checked' : ''} style="width:24px;height:24px"> I got stuck and kept going in Spanish</label>
  <label class="small" for="sg" style="display:block;margin-top:10px">Something I wanted to say but couldn't</label><input id="sg"></div><button class="pri" data-p="speakdone" style="width:100%">Next</button>`; }
function tick() { if (!P) return; const b = blk(), c = $('clk'); if (c) { const left = b.m * 60 - (Date.now() - P.bStart) / 1000; c.textContent = left > 0 ? Math.floor(left / 60) + ':' + String(Math.floor(left % 60)).padStart(2, '0') : 'Time. Move on'; if (left <= 0) c.style.color = 'var(--gold)'; }
  const l = $('lat'); if (l && !P.rev) { const s = (Date.now() - P.t0) / 1000; l.textContent = s.toFixed(1) + ' s'; l.style.color = s > 4 ? 'var(--gold)' : 'var(--mute)'; } }
function addGap(en, es) { if (!en) return; const id = 'g' + Date.now(); gaps[id] = { id, k: id, en, es: es || '', at: new Date().toISOString(), used: null }; save(); }
function partnerPrompt() { const lines = (st.day?.ids || []).map(item).filter(Boolean);
  return `You are a patient Spanish conversation partner for Seth, an adult beginner who understands some Spanish but gets nervous speaking. Use clear, natural Latin American Spanish, a little slower than normal. Ask one question at a time and wait for his full answer. Respond to what he actually says. Don't interrupt. If he gets stuck: first rephrase in easier Spanish, then give one Spanish keyword, then a short sentence starter, and only then English. Correct no more than one important error during the talk. Include one unexpected but relevant follow-up, and invite him to ask you something back. Keep it about communicating and continuing, not perfect grammar. Today's topic is "${setName(currentSet())}". Work in these lines: ${lines.map(x => x.es).join(' | ')}. After about 5 minutes, end with: three things he communicated well, one or two corrections, and up to three useful phrases he was missing, each in Spanish with English.`; }

/* one-minute recording (baseline) */
let mr = null, mrChunks = [], mrTimer = null;
async function recordMinute() {
  if (mr && mr.state === 'recording') { mr.stop(); return; }
  try { await Mic.open(); } catch (e) { toast('Microphone blocked. Allow it in Chrome settings.', 4000); return; }
  mrChunks = []; mr = new MediaRecorder(Mic.stream); mr.ondataavailable = e => mrChunks.push(e.data);
  mr.onstop = async () => { clearTimeout(mrTimer); P && (P.recording = false); const blob = new Blob(mrChunks, { type: mr.mimeType });
    if (!st.baseline) { await IDB.put('baseline', { date: today(), blob }).catch(() => { }); st.baseline = today(); save(); }
    await IDB.put('rec-' + Date.now(), { date: today(), blob }).catch(() => { });
    drawP(); const m = $('recmsg'); if (m) m.textContent = 'Saved. Listen back once and pick one thing to improve.'; };
  mr.start(); P.recording = true; drawP(); mrTimer = setTimeout(() => mr && mr.state === 'recording' && mr.stop(), 60000);
}

/* ================= help when stuck ================= */
function openHelp(id) { const it = item(id); if (!it) return; id = String(id); stopAudio();
  const words = it.es.split(/\s+/), auto = []; for (let i = 0; i < words.length; i += 3) auto.push(words.slice(i, i + 3).join(' '));
  const h = HELP[id];
  $('mbody').innerHTML = `<div class="row" style="justify-content:space-between"><h3 style="margin:0">Help with this line</h3><button data-m="close">Close</button></div>
   <p class="big" style="margin:10px 0 0">${esc(it.es)}</p><p class="mute">${esc(it.en)}</p>
   <div class="row"><button data-m="slow">▶ Slow</button><button class="pri" data-m="build">Build it up from the end</button></div>
   <p class="small mute">Build-up plays the last bit, then adds a little more each time until it's the whole line. Repeat after each one.</p>
   ${h ? `<h3>Chunks</h3>${h.chunks.map(c => `<span class="chunk">${esc(c[0])}<small>${esc(c[1])}</small></span>`).join('')}
     <h3 style="margin-top:12px">Word by word</h3><p class="small">${h.words.map(w => `<b>${esc(w[0])}</b> ${esc(w[1])}`).join(' · ')}</p>
     ${h.hook ? `<h3>Memory hook</h3><p>${esc(h.hook)}</p>` : ''}${h.pattern ? `<h3>Pattern to reuse</h3><p>${esc(h.pattern)}</p>` : ''}`
   : `<h3>Chunks</h3>${auto.map(a => `<span class="chunk">${esc(a)}</span>`).join('')}<p class="small mute">Detailed help (word by word, memory hook) is added set by set.</p>`}`;
  $('modal').classList.add('on'); $('modal').dataset.id = id; }
async function buildUp(id) { const it = item(id), w = it.es.split(/\s+/), steps = []; for (let n = Math.min(2, w.length); n < w.length; n += 2) steps.push(w.slice(-n).join(' ')); steps.push(it.es);
  for (const s of steps) { if (!$('modal').classList.contains('on')) return; if (s === it.es) await play(id, true); else await speakTTS(s, 'es', true); await wait(Math.max(1500, s.split(' ').length * 700)); } }

/* ================= walk track ================= */
let walking = false, lock = null;
async function walk() { const ids = [...new Set([...(st.day?.ids || ensureDay()), ...dueIds()])]; if (!ids.length) return; walking = true; try { lock = await navigator.wakeLock?.request('screen'); } catch (e) { }
  const draw = (it, s, es) => { $('mbody').innerHTML = `<div class="row" style="justify-content:space-between"><h3 style="margin:0">Walk track</h3><button data-m="stopwalk">Stop</button></div><p class="small mute">${esc(s)}</p>${it ? `<p class="big">${esc(it.en)}</p><p class="big" style="color:var(--teal2)">${es ? esc(it.es) : ''}</p>` : ''}`; };
  $('modal').classList.add('on'); $('modal').dataset.id = '';
  while (walking) for (const id of shuffle(ids)) { const it = item(id); if (!it || !walking) continue;
    draw(it, 'Say it in Spanish…'); await speakTTS(it.en, 'en'); if (!walking) break; await wait(4000); if (!walking) break;
    draw(it, 'Native', 1); await play(id); await wait(2000); if (!walking) break; draw(it, 'Again, slowly. Repeat it.', 1); await play(id, true); await wait(3500); } }
function stopWalk() { walking = false; stopAudio(); try { lock && lock.release(); } catch (e) { } $('modal').classList.remove('on'); }

/* ================= events ================= */
document.addEventListener('click', e => {
  const sp = e.target.closest('.words span'); if (sp && P) { speakTTS(sp.dataset.w, 'es', true); return; }
  const t = e.target.closest('button'); if (!t) return;
  if (t.dataset.w) { wClick(t); return; }
  if (t.closest('#nav')) { view = t.dataset.v; render(); scrollTo(0, 0); return; }
  const a = t.dataset.a, p = t.dataset.p, m = t.dataset.m, id = t.dataset.id;
  if (a === 'start') begin(t.dataset.k); if (a === 'night') start('night');
  if (a === 'resume') { P = loadCur(); $('player').classList.add('on'); P.bStart = Date.now(); reset(); drawP(); }
  if (a === 'restart') { askRestart = true; render(); } if (a === 'restart-no') { askRestart = false; render(); }
  if (a === 'restart-yes') restartLines(); if (a === 'restart-undo') undoRestart();
  if (a === 'discard') { P = null; saveCur(); render(); }
  if (a === 'len') { st.len = st.len === 'short' ? 'full' : 'short'; save(); render(); }
  if (a === 'say') play(id); if (a === 'help') openHelp(id); if (a === 'more') addMore(3); if (a === 'walk') walk();
  if (a === 'addl') { ensureDay().push(String(id)); save(); libList(); }
  if (a === 'lad') { st.ladder = +t.dataset.n; save(); render(); }
  if (a === 'used') { gaps[id].used = today(); const c = cards[id]; if (c && c.state === 'review') c.ivl = Math.max(c.ivl, 3); save(); render(); }
  if (a === 'gdel') { delete gaps[id]; save(); render(); }
  if (a === 'gedit') { $('gEn').value = gaps[id].en; delete gaps[id]; save(); $('gEs').focus(); }
  if (a === 'export') { const b = new Blob([JSON.stringify({ st, cards, gaps, logs })], { type: 'application/json' }); const u = URL.createObjectURL(b), l = document.createElement('a'); l.href = u; l.download = 'spanish-backup-' + today() + '.json'; l.click(); setTimeout(() => URL.revokeObjectURL(u), 3000); }
  if (m === 'close') { stopAudio(); $('modal').classList.remove('on'); } if (m === 'slow') play($('modal').dataset.id, true);
  if (m === 'build') buildUp($('modal').dataset.id); if (m === 'stopwalk') stopWalk();
  if (!P || !p) return; const b = blk();
  if (p === 'next') nextBlock(); if (p === 'exit') { stopAudio(); Mic.cancel && Mic.cancel(); clearInterval(clock); $('player').classList.remove('on'); Mic.close(); render(); } if (p === 'close') closeP();
  if (p === 'play') play(curId()); if (p === 'slow') play(curId(), true); if (p === 'help') openHelp(curId());
  if (p === 'mic') { if (Mic.busy) Mic.cancel && Mic.cancel(); else go(); }
  if (p === 'show') { stopAudio(); Mic.cancel && Mic.cancel(); if (b.k === 'recall') { P.res = null; P.grade = null; P.why = 'Rate yourself honestly.'; P.rev = true; play(curId()); } else P.rev = !P.rev; drawP(); }
  if (p === 'idk') { Mic.cancel && Mic.cancel(); P.res = { heard: false }; P.grade = 'again'; P.why = "No problem. Listen, repeat it, and it'll come back in a minute."; P.rev = true; drawP(); play(curId()); }
  if (p === 'grade') { P.grade = t.dataset.g; drawP(); }
  if (p === 'commit') commitGrade(P.grade);
  if (p === 'adv') nextCard();
  if (p === 'miss2') { P.q.mean.splice(P.qi + 3, 0, curId()); nextCard(); }
  if (p === 'ax') { P.ctx[b.k] = +t.dataset.n; nextBlock(); }
  if (p === 'q+' || p === 'q-') { P.ctx.q = Math.max(0, P.ctx.q + (p === 'q+' ? 1 : -1)); const sg = $('sg')?.value; drawP(); if (sg && $('sg')) $('sg').value = sg; }
  if (p === 'copy') { const txt = partnerPrompt(); (navigator.clipboard ? navigator.clipboard.writeText(txt) : Promise.reject()).then(() => { $('cpd').textContent = 'Copied. Paste it into Claude, then switch to voice.'; }, () => { $('cpd').textContent = txt; }); }
  if (p === 'recone') recordMinute();
  if (p === 'speakdone') { P.ctx.rec = $('rec').checked; addGap(($('sg').value || '').trim()); nextBlock(); }
  if (p === 'link') { const u = ($('lu').value || '').trim(), n = ($('ln').value || '').trim() || 'My clip'; if (/^https:\/\//.test(u)) { st.links = [...(st.links || []), { n, u }].slice(-6); save(); drawP(); } }
  if (p === 'clipdone') { P.ctx.detail = ($('det').value || '').trim(); addGap(($('cg').value || '').trim()); nextBlock(); }
  saveCur();
});
document.addEventListener('submit', e => { if (e.target.id === 'gapf') { e.preventDefault(); addGap($('gEn').value.trim(), $('gEs').value.trim()); render(); } });
document.addEventListener('input', e => { if (e.target.id === 'q') libList(); if (P && e.target.id === 'rec') P.ctx.rec = e.target.checked; });
document.addEventListener('change', e => { const t = e.target; if (t.id === 'fs') libList(); if (t.id === 'cap') { st.cap = +t.value; save(); } if (t.id === 'auto') { st.auto = t.checked; save(); }
  if (t.id === 'imp' && t.files[0]) { t.files[0].text().then(s => { const o = JSON.parse(s); if (!o.st || !o.cards) throw 0; st = Object.assign(st, o.st); cards = o.cards; gaps = o.gaps || {}; logs = o.logs || {}; save(); toast('Backup restored.'); render(); }).catch(() => toast('That file is not a backup from this app.')); } });
$('modal').addEventListener('click', e => { if (e.target.id === 'modal') { if (walking) stopWalk(); if (WD) { WD = null; if (view === 'words') render(); } stopAudio(); $('modal').classList.remove('on'); } });
window.addEventListener('resize', () => drawPitch());

/* ================= boot ================= */
load();
Promise.all([fetch('data.json').then(r => r.json()), fetch('help.json').then(r => r.ok ? r.json() : {}).catch(() => ({})), fetch('words.json').then(r => r.ok ? r.json() : []).catch(() => []), fetch('links.json').then(r => r.ok ? r.json() : {}).catch(() => ({}))]).then(([d, h, w, k]) => { LINK = k || {}; SETS = d.sets; L = d.s; ORD = d.order && d.order.length === L.length ? d.order : L.map((_, i) => i + 1); HELP = h || {}; WORDS = w || []; render(); })
  .catch(() => { $('main').innerHTML = '<div class="card"><h2>Could not load the sentences</h2><p>Check your connection and reload.</p></div>'; });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => { });
}
