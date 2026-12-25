/* Fuse & contactor check engine. A line-for-line port of fuseagent/calcs.py and
   fuseagent/checks.py, so the page and the Python repo give the same answers.
   Missing data gives UNVERIFIED, never a guess. */
(function (root) {
  "use strict";
  const PASS = "PASS", FAIL = "FAIL", U = "UNVERIFIED";
  const fmt = (x, d = 0) => Number(x).toFixed(d);
  // Python-style %.3g (e.g. 4.6e+08) and str(float) (e.g. 2.0), so text matches the repo
  const g3 = (x) => {
    const e = Math.floor(Math.log10(Math.abs(x)));
    if (e < -4 || e >= 3) {
      let [m, ex] = Number(x).toExponential(2).split("e");
      m = m.replace(/\.?0+$/, "");
      const n = parseInt(ex, 10);
      return `${m}e${n < 0 ? "-" : "+"}${String(Math.abs(n)).padStart(2, "0")}`;
    }
    return String(Number(Number(x).toPrecision(3)));
  };
  const pf = (x) => (Number.isInteger(+x) ? `${x}.0` : String(x));

  // ---------- calcs ----------
  const faultCurrent = (v, rp, re) => v / (rp + re);
  const timeConstant = (l, rp, re) => l / (rp + re);
  const adiabaticLimit = (k, s) => (k * s) ** 2;

  function meltTime(curve, I) {
    const pts = curve.map(([i, t]) => [+i, +t]).sort((a, b) => a[0] - b[0]);
    if (!pts.length || I < pts[0][0] || I > pts[pts.length - 1][0]) return null;
    for (let n = 0; n < pts.length - 1; n++) {
      const [i0, t0] = pts[n], [i1, t1] = pts[n + 1];
      if (i0 <= I && I <= i1) {
        if (i1 === i0) return t0;
        const f = (Math.log(I) - Math.log(i0)) / (Math.log(i1) - Math.log(i0));
        return Math.exp(Math.log(t0) + f * (Math.log(t1) - Math.log(t0)));
      }
    }
    return pts[pts.length - 1][1];
  }

  function bandMinTime(band, I) {
    const pts = band.filter((b) => b[1] != null).map((b) => [+b[0], +b[1]]);
    return pts.length >= 2 ? meltTime(pts, I) : null;
  }

  function derateFactor(table, amb) {
    const pts = Object.entries(table || {}).map(([t, f]) => [+t, +f]).sort((a, b) => a[0] - b[0]);
    if (!pts.length) return 1;
    if (amb <= pts[0][0]) return pts[0][1];
    if (amb >= pts[pts.length - 1][0]) return pts[pts.length - 1][1];
    for (let n = 0; n < pts.length - 1; n++) {
      const [t0, f0] = pts[n], [t1, f1] = pts[n + 1];
      if (t0 <= amb && amb <= t1) return f0 + (f1 - f0) * (amb - t0) / (t1 - t0);
    }
    return pts[pts.length - 1][1];
  }

  function ratingAt(ratings, v) {
    const ok = (ratings || []).filter((r) => r.voltage >= v);
    return ok.length ? ok.reduce((a, b) => (b.voltage < a.voltage ? b : a)) : null;
  }

  // melting current It for a melting time t (melt curve read the other way); null outside the time range
  function meltCurrent(curve, t) {
    const pts = curve.map(([i, tt]) => [+i, +tt]).sort((a, b) => a[0] - b[0]);
    if (!pts.length) return null;
    const ts = pts.map((x) => x[1]);
    if (t > Math.max(...ts) || t < Math.min(...ts)) return null;
    for (let n = 0; n < pts.length - 1; n++) {
      const [i0, t0] = pts[n], [i1, t1] = pts[n + 1];
      if (Math.min(t0, t1) <= t && t <= Math.max(t0, t1)) {
        if (t1 === t0) return i0;
        const f = (Math.log(t) - Math.log(t0)) / (Math.log(t1) - Math.log(t0));
        return Math.exp(Math.log(i0) + f * (Math.log(i1) - Math.log(i0)));
      }
    }
    return null;
  }

  // ---------- Eaton dimensioning (port of fuseagent/eaton.py) ----------
  const J_REC = 1.3;
  const KE_CONNECTION = [[5, 0.50], [7, 0.62], [10, 0.70], [15, 0.78], [20, 0.83], [30, 0.90], [40, 0.94],
    [50, 0.965], [60, 0.98], [70, 0.99], [80, 0.995], [100, 1.0]];
  const B_CURVE = [[1, 0.22], [10, 0.25], [120, 0.56], [1000, 0.64]];
  const OVERLOAD_PF = [0.60, 0.50];   // Eaton Fig. 5, strictest case (peaks several times a day): overload > 1 s, impulse <= 1 s
  function lin(pts, x) {
    if (x <= pts[0][0]) return pts[0][1];
    if (x >= pts[pts.length - 1][0]) return pts[pts.length - 1][1];
    for (let n = 0; n < pts.length - 1; n++) {
      const [x0, y0] = pts[n], [x1, y1] = pts[n + 1];
      if (x0 <= x && x <= x1) return y0 + (y1 - y0) * (x - x0) / (x1 - x0);
    }
    return pts[pts.length - 1][1];
  }
  const recommendedArea = (iN) => iN / J_REC;
  function keConnection(area, iN) {
    if (blank(area)) return 1.0;
    const pct = 100 * area / recommendedArea(iN);
    return pct < KE_CONNECTION[0][0] ? null : lin(KE_CONNECTION, pct);
  }
  const bFactor = (Tmin) => lin(B_CURVE.map(([t, b]) => [Math.log10(t), b]), Math.log10(Math.max(Tmin, 1e-9)));
  const overloadPf = (t) => OVERLOAD_PF[t > 1 ? 0 : 1];

  // ---------- load profile (port of fuseagent/profile.py) ----------
  function fromTimeSeries(points) {
    const pts = points.map(([t, i]) => [+t, +i]).sort((a, b) => a[0] - b[0]);
    const out = [];
    for (let n = 0; n < pts.length - 1; n++) if (pts[n + 1][0] > pts[n][0]) out.push([pts[n + 1][0] - pts[n][0], pts[n][1]]);
    return out;
  }
  const SWING_WINDOW = 60;
  // Breakline's estimate: G = 1.25 (steady load) + 0.35 x share of the fuse's allowed heating that cycles, max 1.6
  const cyclicG = (prof, ib) => { const s = Math.min(1, Math.max(0, (prof.i_hi ** 2 - prof.i_lo ** 2) / ib ** 2)); return { s, G: 1.25 + 0.35 * s }; };
  function profileStats(segsIn, window = 600) {
    const segs = segsIn.map(([d, i]) => [+d, +i]).filter(([d]) => d > 0);
    if (!segs.length) throw new Error("empty profile");
    const b = [0], F = [0];
    for (const [d, i] of segs) { b.push(b[b.length - 1] + d); F.push(F[F.length - 1] + i * i * d); }
    const T = b[b.length - 1], FT = F[F.length - 1], rms = Math.sqrt(FT / T);
    const Fp = (t) => {
      const k = Math.floor(t / T), r = t - k * T;
      let lo = 0, hi = segs.length - 1;               // last j with b[j] <= r
      while (lo < hi) { const m = (lo + hi + 1) >> 1; if (b[m] <= r) lo = m; else hi = m - 1; }
      return k * FT + F[lo] + segs[lo][1] ** 2 * (r - b[lo]);
    };
    const W = window, starts = new Set();
    for (let j = 0; j < segs.length; j++) { starts.add(b[j]); starts.add((((b[j] - W) % T) + T) % T); }
    let best = 0;
    for (const s0 of starts) best = Math.max(best, (Fp(s0 + W) - Fp(s0)) / W);
    const pulses = []; let cur = null; const i_of = ([, i]) => i;
    segs.forEach(([d, i], j) => {
      if (Math.abs(i) > rms) {
        if (!cur) cur = { start: b[j], dur: 0, i_rms: 0, i_max: 0, segs: [] };
        cur.segs.push([b[j], d, i]); cur.dur += d; cur.i_max = Math.max(cur.i_max, Math.abs(i));
      } else if (cur) { pulses.push(cur); cur = null; }
    });
    if (cur) pulses.push(cur);
    // the profile repeats: a pulse running off the end continues into the one at t = 0
    if (pulses.length > 1 && pulses[0].start === 0 && Math.abs(i_of(segs[segs.length - 1])) > rms) {
      const last = pulses.pop(), first = pulses.shift();
      last.segs.push(...first.segs); last.dur += first.dur; last.i_max = Math.max(last.i_max, first.i_max);
      pulses.unshift(last);
    }
    for (const p of pulses) p.i_rms = Math.sqrt(p.segs.reduce((a, [, d, i]) => a + i * i * d, 0) / p.dur);
    // 60 s RMS steps (how fast a large fuse element heats and cools), 5th and 95th percentile: the cyclic swing
    const Ws = Math.min(SWING_WINDOW, T), n = Math.min(20000, Math.max(200, Math.ceil(T)));
    const iw = Array.from({ length: n }, (_, k) => Math.sqrt(Math.max(0, Fp(k * T / n) - Fp(k * T / n - Ws)) / Ws)).sort((a, b) => a - b);
    const pc = (q) => iw[Math.min(n - 1, Math.floor(q * n))];
    return { period: T, rms, i_hi: pc(0.95), i_lo: pc(0.05), rms_window: Math.sqrt(best), window: W, peak: Math.max(...segs.map(([, i]) => Math.abs(i))),
      mean: segs.reduce((a, [d, i]) => a + Math.abs(i) * d, 0) / T, pulses, segs };
  }

  // ---------- busbar (port of fuseagent/busbar.py): Melsom & Booth cooling ----------
  const MB_C = 24.9 ** 2 * 1e-4;
  const MATERIALS = {
    Cu: { name: "Copper", rho20: 1.83e-8, alpha: 0.004, dens: 8960, cp: 385, K: 226, beta: 234.5 },
    Al: { name: "Aluminium", rho20: 2.90e-8, alpha: 0.004, dens: 2703, cp: 897, K: 148, beta: 228.0 },
  };
  const K1_EA = [0.05, 0.06, 0.08, 0.10, 0.12, 0.14, 0.16, 0.18, 0.20];
  const K1 = { 2: [1.63, 1.73, 1.76, 1.80, 1.83, 1.85, 1.87, 1.89, 1.91], 3: [2.40, 2.45, 2.50, 2.55, 2.60, 2.63, 2.65, 2.68, 2.70] };
  const barArea = (b) => b.n * b.width_mm * b.thick_mm;
  const barPerimCm = (b) => 2 * (b.width_mm + b.thick_mm * (b.stacked ? b.n : 1)) / 10;
  function barK1(b) {
    if (b.n === 1 || b.stacked) return 1;
    const ea = b.thick_mm / b.width_mm;
    if (!K1[b.n] || ea < K1_EA[0] || ea > K1_EA[K1_EA.length - 1]) return null;
    return lin(K1_EA.map((x, i) => [x, K1[b.n][i]]), ea);
  }
  const barK = (b) => { const a = barK1(b); return a == null ? null : a * b.k2 * b.k3 * b.k4; };
  function mbCurrent(b, tc, ta) {
    const m = MATERIALS[b.mat], sCm2 = barArea(b) / 100 / (b.stacked ? 1 : b.n), rho = m.rho20 * 1e8 * (1 + m.alpha * (tc - 20));
    return barK(b) * 24.9 * (tc - ta) ** 0.61 * sCm2 ** 0.5 * barPerimCm(b) ** 0.39 / Math.sqrt(rho);
  }
  const barRho = (b, T) => { const m = MATERIALS[b.mat]; return m.rho20 * (1 + m.alpha * (T - 20)); };
  const barResistance = (b, T) => barRho(b, T) * (b.length_mm / 1e3) / (barArea(b) * 1e-6);
  const barLoss = (b, T, Ta) => barK(b) ** 2 * MB_C * Math.max(T - Ta, 0) ** 1.22 * barPerimCm(b) ** 0.78 / (b.stacked ? 1 : b.n);
  const barNet = (b, I, T, Ta) => I * I * barRho(b, T) / (barArea(b) * 1e-6) - barLoss(b, T, Ta);
  function barSteady(b, I, Ta, tMax = 1000) {
    if (barNet(b, I, tMax, Ta) > 0) return null;
    let lo = Ta, hi = tMax;
    for (let k = 0; k < 80; k++) { const m = 0.5 * (lo + hi); if (barNet(b, I, m, Ta) > 0) lo = m; else hi = m; }
    return 0.5 * (lo + hi);
  }
  function barTau(b, T, Ta) {
    const m = MATERIALS[b.mat], dT = Math.max(T - Ta, 1);
    return m.dens * m.cp * barArea(b) * 1e-6 / (1.22 * barLoss(b, Ta + dT, Ta) / dT);
  }
  function barTransient(b, segs, Ta, maxCycles = 2000, tol = 0.05) {
    const m = MATERIALS[b.mat], cap = m.dens * m.cp * barArea(b) * 1e-6, tau = barTau(b, Ta + 30, Ta);
    const period = segs.reduce((a, [d]) => a + d, 0);
    // start at the steady temperature for the profile RMS, not ambient: when tau >> period,
    // warming up from ambient takes far more cycles than maxCycles allows
    const rms = Math.sqrt(segs.reduce((a, [d, I]) => a + I * I * d, 0) / period);
    let T = barSteady(b, rms, Ta) ?? Ta, prev = null, ts = [], Ts = [];
    for (let cyc = 0; cyc < maxCycles; cyc++) {
      ts = [0]; Ts = [T]; let t = 0;
      for (const [d, I] of segs) {
        const n = Math.max(1, Math.ceil(d / (tau / 200))), dt = d / n;
        const every = Math.max(1, Math.ceil(n / 20));
        for (let k = 0; k < n; k++) { T += dt * barNet(b, I, T, Ta) / cap; t += dt; if ((k + 1) % every === 0 && k + 1 < n) { ts.push(t); Ts.push(T); } }
        ts.push(t); Ts.push(T);
      }
      if (prev != null && Math.abs(T - prev) * Math.max(1, tau / period) < tol) return { ts, Ts, peak: Math.max(...Ts), cycles: cyc + 1, tau, converged: true };
      prev = T;
    }
    return { ts, Ts, peak: Math.max(...Ts), cycles: maxCycles, tau, converged: false };
  }
  // For the chart: the bar from ambient, the profile repeated back to back until a cycle ends within tol of
  // the last one (settled) or 5 time constants pass. `settledAt` is the time that last cycle starts.
  function barWarmup(b, segs, Ta, tol = 0.05, maxCycles = 500) {
    const m = MATERIALS[b.mat], cap = m.dens * m.cp * barArea(b) * 1e-6, tau = barTau(b, Ta + 30, Ta);
    const period = segs.reduce((a, [d]) => a + d, 0);
    let T = Ta, t = 0, prev = null, start = 0;
    const ts = [0], Ts = [T];
    for (let cyc = 0; cyc < maxCycles; cyc++) {
      start = t;
      for (const [d, I] of segs) {
        const n = Math.max(1, Math.ceil(d / (tau / 200))), dt = d / n, every = Math.max(1, Math.ceil(n / 20));
        for (let k = 0; k < n; k++) { T += dt * barNet(b, I, T, Ta) / cap; t += dt; if ((k + 1) % every === 0 || k + 1 === n) { ts.push(t); Ts.push(T); } }
      }
      if (prev != null && Math.abs(T - prev) < tol) return { ts, Ts, settledAt: start, cycles: cyc + 1, period, settled: true };
      if (t >= 5 * tau && cyc > 0) break;
      prev = T;
    }
    return { ts, Ts, settledAt: start, cycles: Math.round(t / period), period, settled: false };
  }
  const adiabaticK = (mat, ti, tf) => { const m = MATERIALS[mat]; return m.K * Math.sqrt(Math.log((tf + m.beta) / (ti + m.beta))); };
  const barAdiabatic = (b, ti, tf) => (adiabaticK(b.mat, ti, tf) * barArea(b)) ** 2;

  const R = (name, status, value, limit, detail, sources) => ({ name, status, value, limit, detail, sources });
  const missing = (name, what, src) => R(name, U, null, null, `${what} not published`, [src]);
  // An optional pack input left blank skips its check: shown, but not counted in the verdict.
  const SKIP = "SKIPPED";
  const skip = (name, what) => R(name, SKIP, null, null, `${what} not entered, so this check is skipped`, []);
  const blank = (x) => x == null || Number.isNaN(x);

  // ---------- checks ----------
  function checkVoltage(p, f, c) {
    return [["Fuse voltage rating", f.v_rated, f.source], ["Contactor voltage rating", c.v_max, c.source]]
      .map(([l, r, s]) => r == null ? missing(l, l, s)
        : R(l, r >= p.v_max ? PASS : FAIL, r, p.v_max, `rated ${fmt(r)} V vs pack max ${fmt(p.v_max)} V`, [s]));
  }

  function checkBreaking(p, f, k) {
    const isc = faultCurrent(p.v_max, p.r_pack, p.r_ext);
    const tau = blank(p.l_loop) ? null : timeConstant(p.l_loop, p.r_pack, p.r_ext);
    const need = isc * k.breaking_margin;
    const out = [R("Fuse breaking capacity", f.breaking_capacity >= need ? PASS : FAIL, f.breaking_capacity, need,
      `I_sc = ${fmt(isc / 1e3, 2)} kA, x${pf(k.breaking_margin)} margin = ${fmt(need / 1e3, 2)} kA; ` +
      `fuse breaks ${fmt(f.breaking_capacity / 1e3, 1)} kA`, [f.source])];
    if (blank(p.l_loop)) {
      out.push(skip("Fuse tested time constant", "Loop inductance"));
    } else if (f.tau_tested == null) {
      out.push(R("Fuse tested time constant", U, null, tau,
        `circuit tau = ${fmt(tau * 1e3, 2)} ms; fuse L/R not published`, [f.source]));
    } else {
      out.push(R("Fuse tested time constant", f.tau_tested >= tau ? PASS : FAIL, f.tau_tested, tau,
        `circuit tau = ${fmt(tau * 1e3, 2)} ms; fuse rated to ${fmt(f.tau_tested * 1e3, 2)} ms`, [f.source]));
    }
    return out;
  }

  function checkCoordination(p, f, c, basis) {
    const ratings = basis === "repeatable" ? c.break_repeatable : c.break_one_time;
    const name = `Coordination gap (${basis} break)`;
    if (f.i_min_break == null) return R(name, U, null, null, "fuse minimum breaking current not published", [f.source]);
    const r = ratingAt(ratings, p.v_max);
    if (!r) {
      const given = (ratings || []).map((x) => `${fmt(x.current)} A @ ${fmt(x.voltage)} V`).join(", ") || "none";
      return R(name, U, null, f.i_min_break,
        `no ${basis} breaking rating at or above ${fmt(p.v_max)} V (datasheet gives: ${given})`, [c.source]);
    }
    const ok = r.current >= f.i_min_break;
    return R(name, ok ? PASS : FAIL, r.current, f.i_min_break,
      `contactor breaks ${fmt(r.current)} A @ ${fmt(r.voltage)} V; fuse only clears above ${fmt(f.i_min_break)} A` +
      (ok ? "" : `; ${fmt(r.current)} to ${fmt(f.i_min_break)} A has no rated interrupter`), [c.source, f.source]);
  }

  // Uses only an I2t withstand the datasheet publishes; without one the check is skipped.
  function checkWeld(f, c) {
    const n = "Contactor weld (I2t withstand)";
    if (c.i2t_withstand == null) return R(n, SKIP, null, null, "contactor I2t withstand not published, so this check is skipped", [c.source]);
    if (f.i2t_clearing == null) return missing(n, "fuse total clearing I2t", f.source);
    const ok = f.i2t_clearing <= c.i2t_withstand;
    return R(n, ok ? PASS : FAIL, f.i2t_clearing, c.i2t_withstand,
      `fuse let-through ${g3(f.i2t_clearing)} vs withstand ${g3(c.i2t_withstand)} A2s`, [f.source, c.source]);
  }

  function checkCable(p, f, k) {
    const n = "Cable adiabatic withstand";
    if (p.cable_off) return R(n, SKIP, null, null, "Cable check turned off, so this check is skipped", []);
    if (blank(p.cable_area_mm2)) return skip(n, "Cable size");
    if (f.i2t_clearing == null) return missing(n, "fuse total clearing I2t", f.source);
    const lim = adiabaticLimit(p.cable_k, p.cable_area_mm2), need = f.i2t_clearing * k.cable_i2t_margin;
    return R(n, lim >= need ? PASS : FAIL, lim, need,
      `k2S2 = (${fmt(p.cable_k)} x ${fmt(p.cable_area_mm2)})^2 = ${g3(lim)} A2s; ` +
      `fuse let-through ${g3(f.i2t_clearing)} x${pf(k.cable_i2t_margin)} = ${g3(need)} A2s`, [f.source]);
  }

  function fuseIb(f, tAmb, k) {
    if (!f.derate || !Object.keys(f.derate).length) return { ib: null, why: `no temperature derating (Kt) published for ${fmt(tAmb)} C` };
    // conductor at the fuse assumed at the maker's recommended size (Busbar tab checks the bar against it)
    const x = { kt: derateFactor(f.derate, tAmb), enc: k.enclosure_factor ?? 1 };
    return { ib: f.i_rated * x.kt * x.enc, k: x };
  }
  const ibText = (f, x, ib) => `Ib = ${fmt(f.i_rated)} A x Kt ${fmt(x.kt, 2)} x Ke ${fmt(x.enc, 2)} = ${fmt(ib)} A`;

  // Continuous carry by terminal conductor: the biggest conductor the datasheet lists sets the rating,
  // and the note names the smallest listed conductor that still carries `need`.
  function contRating(c, need) {
    const rows = (c.i_cont_conductors || []).map(([mm2, a]) => [+mm2, +a]).filter(([mm2, a]) => mm2 > 0 && a > 0).sort((x, y) => x[0] - y[0] || x[1] - y[1]);
    const fit = rows.find(([, a]) => a >= need);
    return { a: Math.max(c.i_cont, ...rows.map((r) => r[1])), note: fit ? `; min conductor ${fmt(fit[0])} mm2` : "", min: rows[0]?.[0] };
  }

  function checkContinuous(p, f, c, k) {
    const n = "Fuse continuous (Ib, K factors)", r = fuseIb(f, p.t_amb_max, k);
    const rf = r.ib == null
      ? R(n, U, f.i_rated, p.i_cont, `${fmt(f.i_rated)} A rating, ${r.why}`, [f.source])
      : R(n, r.ib >= p.i_cont ? PASS : FAIL, r.ib, p.i_cont, `${ibText(f, r.k, r.ib)} at ${fmt(p.t_amb_max)} C vs ${fmt(p.i_cont)} A`, [f.source]);
    const m = k.contactor_margin ?? 1, need = m * p.i_cont;
    const cr = contRating(c, need);
    const rc = R("Contactor continuous", cr.a >= need ? PASS : FAIL, cr.a, need,
      `rated ${fmt(cr.a)} A vs ${fmt(m, 2)} x ${fmt(p.i_cont)} A = ${fmt(need)} A${cr.note}`, [c.source]);
    return [rf, rc];
  }

  function meltPts(f) {
    if (f.curve && f.curve.length) return [f.curve, "melting curve"];
    if (f.band && f.band.length) {
      const pts = f.band.filter((b) => b[1] != null).map((b) => [+b[0], +b[1]]);
      if (pts.length >= 2) return [pts, "lower edge of published time band"];
    }
    return [null, null];
  }
  const gs = (x) => String(+Number(x).toPrecision(6));   // Python's :g for the values used here

  function checkFuseOverload(p, f, k) {
    const n = "Fuse overload";
    if (blank(p.i_peak) || blank(p.t_peak)) return skip(n, "Peak current and duration");
    const [pts, basis] = meltPts(f);
    if (!pts) return missing(n, "fuse time-current curve", f.source);
    const it = meltCurrent(pts, p.t_peak);
    if (it == null) return R(n, U, null, null, `${gs(p.t_peak)} s is outside the fuse curve's time range`, [f.source]);
    const pf = overloadPf(p.t_peak), lim = pf * it;
    return R(n, p.i_peak < lim ? PASS : FAIL, p.i_peak, lim,
      `It = ${fmt(it)} A at ${gs(p.t_peak)} s (${basis}); ${fmt(pf * 100)} % x It = ${fmt(lim)} A ` +
      `(${p.t_peak > 1 ? "overload > 1 s" : "impulse <= 1 s"}, worst case: several times a day) vs peak ${fmt(p.i_peak)} A`, [f.source]);
  }

  function checkProfile(f, c, k, prof, tAmb) {
    const names = ["Fuse RMS, worst window", "Fuse cyclic load G",
      "Fuse pulse ageing B", "Contactor RMS, worst window"];
    if (!prof) return names.map((n) => R(n, SKIP, null, null, "no load profile entered, so this check is skipped", []));
    const win = `${gs(prof.window / 60)} min`, out = [], r = fuseIb(f, tAmb, k);
    if (r.ib == null) out.push(R(names[0], U, prof.rms_window, null, r.why, [f.source]), R(names[1], U, prof.rms, null, r.why, [f.source]));
    else {
      out.push(R(names[0], prof.rms_window <= r.ib ? PASS : FAIL, prof.rms_window, r.ib, `worst ${win} RMS ${fmt(prof.rms_window)} A vs Ib ${fmt(r.ib)} A`, [f.source]));
      const { s, G } = cyclicG(prof, r.ib), need = G * prof.rms;
      out.push(R(names[1], need <= r.ib ? PASS : FAIL, need, r.ib, `60 s RMS swings ${fmt(prof.i_lo)} to ${fmt(prof.i_hi)} A, ` +
        `${fmt(s * 100)} % of Ib squared, so G = ${fmt(G, 2)}; G ${fmt(G, 2)} x RMS ${fmt(prof.rms)} A = ${fmt(need)} A vs Ib ${fmt(r.ib)} A`, [f.source]));
    }
    const [pts, basis] = meltPts(f), Tmin = prof.period / 60, B = bFactor(Tmin);
    if (!prof.pulses.length) out.push(R(names[2], PASS, null, null, "no pulses above the profile RMS (steady load)", [f.source]));
    else if (!pts) out.push(missing(names[2], "fuse time-current curve", f.source));
    else {
      const cands = pulseCandidates(prof);
      let worst = null; const unread = [];
      for (const [i, d] of cands) {
        const it = meltCurrent(pts, d);
        if (it == null) { unread.push(d); continue; }
        const q = i / (B * it);
        if (worst == null || q > worst[0]) worst = [q, i, d, it];
      }
      if (!worst) out.push(R(names[2], U, null, null, `pulse durations (${unread.slice(0, 3).map((d) => `${gs(d)} s`).join(", ")}) outside the fuse curve's time range`, [f.source]));
      else {
        const [q, i, d, it] = worst, st = q >= 1 ? FAIL : unread.length ? U : PASS;
        out.push(R(names[2], st, i, B * it, `worst pulse ${fmt(i)} A for ${gs(d)} s vs B ${fmt(B, 2)} x It ${fmt(it)} A = ${fmt(B * it)} A ` +
          `(period ${fmt(Tmin, 1)} min, ${basis})${unread.length ? `; ${unread.length} pulse(s) outside the curve` : ""}`, [f.source]));
      }
    }
    const cm = k.contactor_margin ?? 1, cneed = cm * prof.rms_window, cr = contRating(c, cneed);
    out.push(R(names[3], cneed <= cr.a ? PASS : FAIL, cneed, cr.a, `${fmt(cm, 2)} x worst ${win} RMS ${fmt(prof.rms_window)} A = ${fmt(cneed)} A vs rated ${fmt(cr.a)} A${cr.note}`, [c.source]));
    return out;
  }

  // can the closed contactor carry iPk for tPk? A pass from the short-time ratings names the conductor
  // the datasheet rates them with (its smallest listed one)
  function carry(n, c, iPk, tPk) {
    const r = carryRating(n, c, iPk, tPk);
    const mm2 = contRating(c, 0).min;
    return r.status === PASS && mm2 && !/min conductor/.test(r.detail) ? { ...r, detail: `${r.detail}; min conductor ${fmt(mm2)} mm2` } : r;
  }

  // datasheet carry points, log-log between them
  function carryRating(n, c, iPk, tPk) {
    const cr = contRating(c, iPk);
    if (iPk <= cr.a) return R(n, PASS, cr.a, iPk, `${fmt(iPk)} A is within the ${fmt(cr.a)} A continuous rating${cr.note}`, [c.source]);
    const oc = c.overcurrent || [];
    if (!oc.some((x) => x[1] < 1e8)) return R(n, U, null, iPk, "no overcurrent ratings in datasheet", [c.source]);
    const cover = oc.filter(([i, t]) => i >= iPk && t >= tPk).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    if (cover.length) {
      const [i, t] = cover[0];
      return R(n, PASS, i, iPk, `rated ${fmt(i)} A for ${fmt(t)} s covers ${fmt(iPk)} A for ${fmt(tPk)} s`, [c.source]);
    }
    const pts = oc.filter((x) => x[1] < 1e8).map(([i, t]) => [+i, +t]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const short = pts.filter(([i, t]) => i <= iPk && t < tPk);   // time only falls as current rises
    if (short.length) {
      const [i, t] = short.reduce((a, b) => (b[0] > a[0] || (b[0] === a[0] && b[1] > a[1]) ? b : a));
      return R(n, FAIL, t, tPk, `rated only ${gs(t)} s at ${fmt(i)} A (at or below ${fmt(iPk)} A) vs ${gs(tPk)} s needed`, [c.source]);
    }
    const tOk = pts.length >= 2 ? meltTime(pts, iPk) : null;
    if (tOk == null) return R(n, U, null, iPk, `datasheet gives no rating at ${fmt(iPk)} A (ratings span ${fmt(pts[0][0])}-${fmt(pts[pts.length - 1][0])} A), so ${gs(tPk)} s can't be confirmed`, [c.source]);
    return R(n, tOk >= tPk ? PASS : FAIL, tOk, tPk, `datasheet curve allows ${g3(tOk)} s at ${fmt(iPk)} A vs ${gs(tPk)} s needed`, [c.source]);
  }
  function checkPeak(p, c) {
    const n = "Contactor peak overcurrent";
    if (blank(p.i_peak) || blank(p.t_peak)) return skip(n, "Peak current and duration");
    return carry(n, c, p.i_peak, p.t_peak);
  }
  // per pulse: the run's RMS over its length, and each row inside a multi-row run
  const pulseCandidates = (prof) => prof.pulses.flatMap((pu) => [[pu.i_rms, pu.dur], ...(pu.segs.length > 1 ? pu.segs.map(([, d, i]) => [Math.abs(i), d]) : [])]);
  function checkContactorPulses(c, prof) {
    const n = "Contactor pulses (profile)", cands = pulseCandidates(prof);
    if (!cands.length) return R(n, PASS, null, null, "no pulses above the profile RMS (steady load)", [c.source]);
    const rank = { FAIL: 0, UNVERIFIED: 1, PASS: 2 };
    const rs = cands.map(([i, d]) => [carry(n, c, i, d), i, d]);
    const [r, i, d] = rs.reduce((a, b) => (rank[b[0].status] < rank[a[0].status] || (rank[b[0].status] === rank[a[0].status] && b[1] > a[1]) ? b : a));
    const nBad = r.status !== PASS ? rs.filter((x) => x[0].status === r.status).length : 0;
    return { ...r, detail: `worst pulse ${fmt(i)} A for ${gs(d)} s: ${r.detail}${nBad > 1 ? ` (${nBad} of ${rs.length} pulses)` : ""}` };
  }

  function screenContactor(p, c) {
    const why = [];
    const a = contRating(c, p.i_cont).a;
    if (a < p.i_cont) why.push(`continuous ${fmt(a)} A < RMS ${fmt(p.i_cont)} A`);
    if (c.v_max != null && c.v_max < p.v_max) why.push(`voltage ${fmt(c.v_max)} V < ${fmt(p.v_max)} V`);
    return why;
  }

  function screenFuse(p, f) {
    const why = [];
    if (f.v_rated != null && f.v_rated < p.v_max) why.push(`voltage ${fmt(f.v_rated)} V < ${fmt(p.v_max)} V`);
    if (f.i_rated < p.i_cont) why.push(`rated ${fmt(f.i_rated)} A < RMS ${fmt(p.i_cont)} A`);
    return why;
  }

  // aux (branch) fuse: it sees nearly the full fault, and should be well below the main fuse
  const AUX_RATIO = 1.6;
  function checkAux(p, f, k) {
    const nb = "Aux fuse breaking capacity", nr = "Aux fuse rating ratio";
    const need = faultCurrent(p.v_max, p.r_pack, p.r_ext) * k.breaking_margin;
    const b = blank(k.aux_breaking_capacity) ? R(nb, SKIP, null, null, "aux fuse breaking capacity not entered, so this check is skipped", [])
      : R(nb, k.aux_breaking_capacity >= need ? PASS : FAIL, k.aux_breaking_capacity, need,
        `I_sc x${pf(k.breaking_margin)} margin = ${fmt(need / 1e3, 2)} kA; aux fuse breaks ${fmt(k.aux_breaking_capacity / 1e3, 1)} kA`, []);
    const r = blank(k.aux_i_rated) ? R(nr, SKIP, null, null, "aux fuse rated current not entered, so this check is skipped", [])
      : R(nr, f.i_rated / k.aux_i_rated >= AUX_RATIO ? PASS : FAIL, f.i_rated / k.aux_i_rated, AUX_RATIO,
        `main ${fmt(f.i_rated)} A / aux ${fmt(k.aux_i_rated)} A = ${fmt(f.i_rated / k.aux_i_rated, 1)} x vs ${pf(AUX_RATIO)} x minimum`, [f.source]);
    return [b, r];
  }

  function runAll(p, f, c, k, prof) {
    const res = [...checkVoltage(p, f, c), ...checkBreaking(p, f, k)];
    for (const basis of ["repeatable", "one_time"]) {
      const r = checkCoordination(p, f, c, basis);
      if (basis !== k.contactor_break_basis) { r.name += " (info)"; r.info = true; }
      res.push(r);
    }
    res.push(checkWeld(f, c), checkCable(p, f, k), ...checkContinuous(p, f, c, k).map((r) => (prof ? { ...r, name: `${r.name} (info)`, info: true } : r)), ...[checkFuseOverload(p, f, k), checkPeak(p, c)].map((r) => (prof ? { ...r, name: `${r.name} (info)`, info: true } : r)),
      ...checkProfile(f, c, k, prof, p.t_amb_max));
    if (prof) res.push(checkContactorPulses(c, prof));
    if (k.aux_fuse) res.push(...checkAux(p, f, k));
    return res;
  }

  function verdict(results) {
    const counted = results.filter((r) => !r.name.includes("(info)"));
    if (counted.some((r) => r.status === FAIL)) return FAIL;
    if (counted.some((r) => r.status === U)) return U;
    return PASS;
  }

  // ---------- precharge (port of fuseagent/precharge.py) ----------
  const E12 = [1.0, 1.2, 1.5, 1.8, 2.2, 2.7, 3.3, 3.9, 4.7, 5.6, 6.8, 8.2];
  function nearestE12(r) {
    const d = Math.floor(Math.log10(r)); let best = null;
    for (const e of [d - 1, d, d + 1]) for (const m of E12) { const x = m * 10 ** e; if (best == null || Math.abs(Math.log(x / r)) < Math.abs(Math.log(best / r))) best = x; }
    return +best.toPrecision(3);
  }
  function sizePrecharge(v, c_uF, target_pct = 95, t_target_ms = null, r_ohm = null, attempts = 1) {
    const c = c_uF * 1e-6, k = target_pct / 100, n = Math.log(1 / (1 - k));
    if (r_ohm == null) r_ohm = (t_target_ms * 1e-3) / (c * n);
    const tau = r_ohm * c, e = 0.5 * c * v * v * (1 - (1 - k) ** 2);
    return { r_ohm, tau, t_pre: tau * n, t_99: tau * Math.log(100), i_peak: v / r_ohm, p_peak: v * v / r_ohm,
      energy: e, energy_total: e * attempts, dv_close: (1 - k) * v };
  }
  function checkPrecharge(res, t_max_ms, r_energy_J, relay_current_A) {
    const out = [];
    if (blank(t_max_ms)) out.push(R("Precharge time", SKIP, null, null, "no time limit entered, so this check is skipped", []));
    else out.push(R("Precharge time", res.t_pre * 1e3 <= t_max_ms ? PASS : FAIL, res.t_pre * 1e3, t_max_ms,
      `reaches target in ${fmt(res.t_pre * 1e3)} ms vs limit ${fmt(t_max_ms)} ms`, []));
    if (blank(r_energy_J)) out.push(R("Resistor pulse energy", SKIP, null, null, "resistor energy rating not entered, so this check is skipped", []));
    else out.push(R("Resistor pulse energy", res.energy_total <= r_energy_J ? PASS : FAIL, res.energy_total, r_energy_J,
      `${fmt(res.energy_total, 1)} J per precharge sequence vs rating ${fmt(r_energy_J, 1)} J`, []));
    if (blank(relay_current_A)) out.push(R("Precharge relay current", SKIP, null, null, "relay current rating not entered, so this check is skipped", []));
    else out.push(R("Precharge relay current", res.i_peak <= relay_current_A ? PASS : FAIL, res.i_peak, relay_current_A,
      `peak ${fmt(res.i_peak, 2)} A vs relay rating ${fmt(relay_current_A, 1)} A`, []));
    return out;
  }

  const api = { cyclicG, meltCurrent, keConnection, recommendedArea, bFactor, overloadPf, fuseIb, fromTimeSeries, profileStats,
    MATERIALS, barArea, barK1, barK, mbCurrent, barResistance, barSteady, barTau, barTransient, barWarmup, adiabaticK, barAdiabatic, J_REC,
    sizePrecharge, checkPrecharge, nearestE12, faultCurrent, timeConstant, adiabaticLimit, meltTime, bandMinTime, derateFactor, ratingAt,
    screenContactor, screenFuse, runAll, verdict, PASS, FAIL, U, SKIP };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.FuseEngine = api;
})(typeof self !== "undefined" ? self : this);
