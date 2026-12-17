/* Speech comparison: MFCC + DTW for sound, autocorrelation pitch for melody.
   Works on mono Float32 PCM at 16 kHz. Runs in the browser and in Node. */
(function (root) {
  const SR = 16000, FL = 400, HOP = 160, NFFT = 512, NMEL = 26, NCEP = 13;

  // ---- FFT (radix-2, in place) ----
  function fft(re, im) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
      for (let i = 0; i < n; i += len) {
        let cr = 1, ci = 0;
        for (let k = 0; k < len / 2; k++) {
          const ar = re[i + k], ai = im[i + k];
          const br = re[i + k + len / 2] * cr - im[i + k + len / 2] * ci;
          const bi = re[i + k + len / 2] * ci + im[i + k + len / 2] * cr;
          re[i + k] = ar + br; im[i + k] = ai + bi;
          re[i + k + len / 2] = ar - br; im[i + k + len / 2] = ai - bi;
          const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
        }
      }
    }
  }

  // ---- mel filterbank + DCT, built once ----
  const mel = f => 1127 * Math.log(1 + f / 700), imel = m => 700 * (Math.exp(m / 1127) - 1);
  const FB = (() => {
    const lo = mel(60), hi = mel(7600), pts = [];
    for (let i = 0; i < NMEL + 2; i++) pts.push(Math.floor((NFFT + 1) * imel(lo + (hi - lo) * i / (NMEL + 1)) / SR));
    const fb = [];
    for (let m = 1; m <= NMEL; m++) {
      const f = new Float32Array(NFFT / 2 + 1);
      for (let k = pts[m - 1]; k < pts[m]; k++) f[k] = (k - pts[m - 1]) / Math.max(1, pts[m] - pts[m - 1]);
      for (let k = pts[m]; k < pts[m + 1]; k++) f[k] = (pts[m + 1] - k) / Math.max(1, pts[m + 1] - pts[m]);
      fb.push(f);
    }
    return fb;
  })();
  const HAM = Float32Array.from({ length: FL }, (_, i) => 0.54 - 0.46 * Math.cos(2 * Math.PI * i / (FL - 1)));

  // ---- frame features ----
  function features(x) {
    const nF = Math.max(0, Math.floor((x.length - FL) / HOP) + 1);
    const mfcc = [], db = new Float32Array(nF);
    const re = new Float64Array(NFFT), im = new Float64Array(NFFT);
    for (let f = 0; f < nF; f++) {
      re.fill(0); im.fill(0);
      let e = 0, prev = f * HOP > 0 ? x[f * HOP - 1] : 0;
      for (let i = 0; i < FL; i++) {
        const s = x[f * HOP + i]; e += s * s;
        re[i] = (s - 0.97 * prev) * HAM[i]; prev = s;
      }
      db[f] = 10 * Math.log10(e / FL + 1e-10);
      fft(re, im);
      const pw = new Float64Array(NFFT / 2 + 1);
      for (let k = 0; k <= NFFT / 2; k++) pw[k] = re[k] * re[k] + im[k] * im[k];
      const lm = new Float64Array(NMEL);
      for (let m = 0; m < NMEL; m++) { let s = 0; const w = FB[m]; for (let k = 0; k < w.length; k++) s += w[k] * pw[k]; lm[m] = Math.log(s + 1e-8); }
      const c = new Float32Array(NCEP - 1);
      for (let n = 1; n < NCEP; n++) { let s = 0; for (let m = 0; m < NMEL; m++) s += lm[m] * Math.cos(Math.PI * n * (m + 0.5) / NMEL); c[n - 1] = s; }
      mfcc.push(c);
    }
    return { mfcc, db };
  }

  // keep frames between first and last frame within 35 dB of the loudest
  function trim(F) {
    let mx = -1e9; for (const v of F.db) mx = Math.max(mx, v);
    const th = Math.max(mx - 35, -60);
    let a = 0, b = F.db.length - 1;
    while (a < b && F.db[a] < th) a++;
    while (b > a && F.db[b] < th) b--;
    return { mfcc: F.mfcc.slice(a, b + 1), db: F.db.slice(a, b + 1), start: a, end: b };
  }

  // cepstral mean + variance normalisation (removes most voice/mic differences)
  function cmvn(M) {
    const d = M[0] ? M[0].length : 0, mu = new Float32Array(d), sd = new Float32Array(d);
    for (const v of M) for (let i = 0; i < d; i++) mu[i] += v[i] / M.length;
    for (const v of M) for (let i = 0; i < d; i++) sd[i] += (v[i] - mu[i]) ** 2 / M.length;
    for (let i = 0; i < d; i++) sd[i] = Math.sqrt(sd[i]) || 1;
    return M.map(v => v.map((x, i) => (x - mu[i]) / sd[i]));
  }

  function dtw(A, B) {
    const n = A.length, m = B.length, INF = 1e18;
    const D = new Float64Array((n + 1) * (m + 1)).fill(INF);
    const dist = (i, j) => { let s = 0; const a = A[i], b = B[j]; for (let k = 0; k < a.length; k++) s += (a[k] - b[k]) ** 2; return Math.sqrt(s); };
    const W = m + 1; D[0] = 0;
    const band = Math.max(Math.abs(n - m) + 10, Math.floor(Math.max(n, m) * 0.35));
    for (let i = 1; i <= n; i++) {
      const c = Math.round(i * m / n), lo = Math.max(1, c - band), hi = Math.min(m, c + band);
      for (let j = lo; j <= hi; j++) {
        const d = dist(i - 1, j - 1);
        D[i * W + j] = d + Math.min(D[(i - 1) * W + j], D[i * W + j - 1], D[(i - 1) * W + j - 1]);
      }
    }
    const path = []; let i = n, j = m;
    while (i > 0 && j > 0) {
      path.push([i - 1, j - 1]);
      const a = D[(i - 1) * W + j - 1], b = D[(i - 1) * W + j], c = D[i * W + j - 1];
      if (a <= b && a <= c) { i--; j--; } else if (b <= c) i--; else j--;
    }
    path.reverse();
    const local = path.map(([p, q]) => dist(p, q));
    return { cost: D[n * W + m] / path.length, path, local };
  }

  // autocorrelation pitch, 70–400 Hz, in semitones relative to the speaker's median
  function pitch(x, start, end) {
    const out = [];
    for (let f = start; f <= end; f++) {
      const o = f * HOP, N = 640;
      if (o + N + 230 > x.length) { out.push(null); continue; }
      let e = 0; for (let i = 0; i < N; i++) e += x[o + i] * x[o + i];
      if (e / N < 1e-5) { out.push(null); continue; }
      let best = 0, lag = 0;
      for (let L = 40; L <= 228; L++) {
        let s = 0, e2 = 0;
        for (let i = 0; i < N; i++) { s += x[o + i] * x[o + i + L]; e2 += x[o + i + L] * x[o + i + L]; }
        const r = s / Math.sqrt(e * e2 + 1e-12);
        if (r > best) { best = r; lag = L; }
      }
      out.push(best > 0.55 ? SR / lag : null);
    }
    const v = out.filter(Boolean).sort((a, b) => a - b), med = v[Math.floor(v.length / 2)] || 150;
    let st = out.map(h => h ? 12 * Math.log2(h / med) : null);
    st = st.map(v => v == null ? null : (Math.abs(v) > 7 ? v - 12 * Math.round(v / 12) : v)); // fold octave jumps
    return st.map((v, i) => { if (v == null) return null; const w = st.slice(Math.max(0, i - 3), i + 4).filter(x => x != null).sort((p, q) => p - q); return w[Math.floor(w.length / 2)]; }); // median smooth
  }

  function corr(a, b) {
    const n = a.length; if (n < 8) return null;
    const ma = a.reduce((s, v) => s + v, 0) / n, mb = b.reduce((s, v) => s + v, 0) / n;
    let sab = 0, saa = 0, sbb = 0;
    for (let i = 0; i < n; i++) { sab += (a[i] - ma) * (b[i] - mb); saa += (a[i] - ma) ** 2; sbb += (b[i] - mb) ** 2; }
    return sab / Math.sqrt(saa * sbb + 1e-9);
  }

  // Calibrated: other native voices cost ~2.3–2.6 (score ~90), American-accent readings ~3.2–4.3 (~30–60),
  // the wrong sentence ~3.7–4.2 (~30). Score 50 sits at cost 3.6.
  const CAL = { c50: 3.6, s: 0.5 };
  const toScore = c => Math.round(100 / (1 + Math.exp((c - CAL.c50) / CAL.s)));

  // Ratio of the cost against the right sentence to the cost against other sentences.
  // Cancels out the speaker's voice and the microphone. Calibrated in RCAL.
  const RCAL = { r50: 0.885, s: 0.045 };
  const ratioScore = r => Math.round(100 / (1 + Math.exp((r - RCAL.r50) / RCAL.s)));

  // same "telephone band" filter on every signal (300–3400 Hz), so a clean reference and a phone mic sound alike
  function biquad(x, b0, b1, b2, a1, a2) { const y = new Float32Array(x.length); let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < x.length; i++) { const v = b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2; x2 = x1; x1 = x[i]; y2 = y1; y1 = v; y[i] = v; } return y; }
  function coef(type, f) { const w = 2 * Math.PI * f / SR, c = Math.cos(w), al = Math.sin(w) / (2 * Math.SQRT1_2), a0 = 1 + al;
    return type === 'hp' ? [(1 + c) / 2 / a0, -(1 + c) / a0, (1 + c) / 2 / a0, -2 * c / a0, (1 - al) / a0] : [(1 - c) / 2 / a0, (1 - c) / a0, (1 - c) / 2 / a0, -2 * c / a0, (1 - al) / a0]; }
  const HP = coef('hp', 300), LP = coef('lp', 3400);
  function band(x) { let y = biquad(x, ...HP); y = biquad(y, ...HP); y = biquad(y, ...LP); return biquad(y, ...LP); }

  function prepare(x) { const raw = x; x = band(x); const F = trim(features(x)); return { x, F, M: cmvn(F.mfcc), P: pitch(raw, F.start, F.end) }; }

  /* ref, usr: prepared; words: reference words (Spanish line split on spaces) */
  function compare(ref, usr, words, imps) {
    if (usr.M.length < 15) return { ok: false, reason: 'too_short' };
    const D = dtw(usr.M, ref.M);
    const ic = (imps || []).map(p => dtw(usr.M, p.M).cost), imp = ic.length ? ic.reduce((a, v) => a + v, 0) / ic.length : null;
    const ratio = imp ? D.cost / imp : null;
    const sound = ratio != null ? ratioScore(ratio) : toScore(D.cost);
    // melody: reference pitch warped onto the user's timeline
    const a = [], b = [], curve = [];
    for (const [u, r] of D.path) { const pu = usr.P[u], pr = ref.P[r]; curve.push([u, pu, pr]); if (pu != null && pr != null) { a.push(pu); b.push(pr); } }
    const c = corr(a, b), melody = c == null ? null : Math.max(0, Math.min(100, Math.round((c + 0.1) / 1.0 * 100)));
    // rhythm: how evenly the user's timing tracks the reference
    const n = usr.M.length, m = ref.M.length; let dev = 0;
    for (const [u, r] of D.path) dev += Math.abs(u / n - r / m);
    const rhythm = Math.max(0, Math.min(100, Math.round(100 - dev / D.path.length * 600)));
    // per-word closeness: split the reference span by character count
    const lens = words.map(w => Math.max(1, w.replace(/[^\p{L}]/gu, '').length)), tot = lens.reduce((s, v) => s + v, 0);
    const bounds = []; let acc = 0; for (const l of lens) { bounds.push([acc / tot * m, (acc + l) / tot * m]); acc += l; }
    const perWord = bounds.map(([s, e]) => {
      let sum = 0, cnt = 0;
      D.path.forEach(([, r], k) => { if (r >= s && r < e) { sum += D.local[k]; cnt++; } });
      return cnt ? (imp ? ratioScore(sum / cnt / imp) : toScore(sum / cnt)) : null;
    });
    return { ok: true, sound, melody, rhythm, perWord, cost: D.cost, ratio, curve, durUser: n / 100, durRef: m / 100 };
  }

  const api = { SR, features, trim, cmvn, dtw, pitch, prepare, compare, CAL, toScore, RCAL, ratioScore };
  if (typeof module !== 'undefined') module.exports = api; else root.Speech = api;
})(this);
