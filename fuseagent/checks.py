"""Pass/fail checks. Each returns a CheckResult; none of them guesses missing data."""
from __future__ import annotations
from dataclasses import replace

from . import eaton
from .calcs import (adiabatic_limit, band_min_time, derate_factor, fault_current, melt_current,
                    melt_time, time_constant)
from .models import CheckResult, Contactor, Criteria, Fuse, PackSpec, Rating, Status

U = Status.UNVERIFIED


def _rating_at(ratings, v):
    """Lowest-voltage rating that still covers v. Never extrapolates upward."""
    ok = [r for r in ratings if r.voltage >= v]
    return min(ok, key=lambda r: r.voltage) if ok else None


def _missing(name, what, src):
    return CheckResult(name, U, None, None, f"{what} not published", [src])


def check_voltage(pack: PackSpec, fuse: Fuse, con: Contactor) -> list:
    out = []
    for label, rated, src in (("Fuse voltage rating", fuse.v_rated, fuse.source),
                              ("Contactor voltage rating", con.v_max, con.source)):
        if rated is None:
            out.append(_missing(label, label, src))
            continue
        out.append(CheckResult(
            label, Status.PASS if rated >= pack.v_max else Status.FAIL,
            rated, pack.v_max, f"rated {rated:.0f} V vs pack max {pack.v_max:.0f} V", [src]))
    return out


def check_breaking_capacity(pack: PackSpec, fuse: Fuse, crit: Criteria) -> list:
    i_sc = fault_current(pack.v_max, pack.r_pack, pack.r_ext)
    tau = time_constant(pack.l_loop, pack.r_pack, pack.r_ext)
    need = i_sc * crit.breaking_margin
    res = [CheckResult(
        "Fuse breaking capacity", Status.PASS if fuse.breaking_capacity >= need else Status.FAIL,
        fuse.breaking_capacity, need,
        f"I_sc = {i_sc/1e3:.2f} kA, x{crit.breaking_margin} margin = {need/1e3:.2f} kA; "
        f"fuse breaks {fuse.breaking_capacity/1e3:.1f} kA", [fuse.source])]
    if fuse.tau_tested is None:
        res.append(CheckResult("Fuse tested time constant", U, None, tau,
                               f"circuit tau = {tau*1e3:.2f} ms; fuse L/R not published", [fuse.source]))
    else:
        res.append(CheckResult(
            "Fuse tested time constant", Status.PASS if fuse.tau_tested >= tau else Status.FAIL,
            fuse.tau_tested, tau,
            f"circuit tau = {tau*1e3:.2f} ms; fuse rated to {fuse.tau_tested*1e3:.2f} ms", [fuse.source]))
    return res


def check_coordination(pack: PackSpec, fuse: Fuse, con: Contactor, crit: Criteria) -> CheckResult:
    """The contactor must break every current below the fuse's minimum breaking current."""
    ratings = con.break_repeatable if crit.contactor_break_basis == "repeatable" else con.break_one_time
    name = f"Coordination gap ({crit.contactor_break_basis} break)"
    if fuse.i_min_break is None:
        return CheckResult(name, U, None, None, "fuse minimum breaking current not published",
                           [fuse.source])
    r = _rating_at(ratings, pack.v_max)
    if r is None:
        rated_vs = ", ".join(f"{x.current:.0f} A @ {x.voltage:.0f} V" for x in ratings) or "none"
        return CheckResult(name, U, None, fuse.i_min_break,
                           f"no {crit.contactor_break_basis} breaking rating at or above "
                           f"{pack.v_max:.0f} V (datasheet gives: {rated_vs})", [con.source])
    ok = r.current >= fuse.i_min_break
    return CheckResult(
        name, Status.PASS if ok else Status.FAIL, r.current, fuse.i_min_break,
        f"contactor breaks {r.current:.0f} A @ {r.voltage:.0f} V; fuse only clears above "
        f"{fuse.i_min_break:.0f} A" + ("" if ok else
        f"; {r.current:.0f} to {fuse.i_min_break:.0f} A has no rated interrupter"),
        [con.source, fuse.source])


def check_weld(fuse: Fuse, con: Contactor, crit: Criteria) -> CheckResult:
    """Fuse let-through I2t must not exceed what the contactor's closed contacts withstand.
    With no published I2t withstand, crit.weld_when_missing decides: derive it from the
    contactor's short-time ratings (I^2 x t for t <= 0.1 s, the largest), skip, or UNVERIFIED."""
    name = "Contactor weld (I2t withstand)"
    if con.i2t_withstand is not None:
        if fuse.i2t_clearing is None:
            return _missing(name, "fuse total clearing I2t", fuse.source)
        ok = fuse.i2t_clearing <= con.i2t_withstand
        return CheckResult(name, Status.PASS if ok else Status.FAIL, fuse.i2t_clearing, con.i2t_withstand,
                           f"fuse let-through {fuse.i2t_clearing:.3g} vs withstand {con.i2t_withstand:.3g} A2s",
                           [fuse.source, con.source])
    mode = crit.weld_when_missing
    if mode == "unverified":
        return _missing(name, "contactor short-time I2t withstand", con.source)
    pts = [(i * i * t, i, t) for i, t in con.overcurrent if t <= 0.1]
    if mode == "derive" and pts:
        if fuse.i2t_clearing is None:
            return _missing(name, "fuse total clearing I2t", fuse.source)
        limit, i, t = max(pts)
        ok = fuse.i2t_clearing <= limit
        return CheckResult(name, Status.PASS if ok else Status.FAIL, fuse.i2t_clearing, limit,
                           f"fuse let-through {fuse.i2t_clearing:.3g} vs {limit:.3g} A2s derived from the contactor's "
                           f"{i:.0f} A for {t * 1e3:g} ms rating (approximate: no I2t withstand published)",
                           [fuse.source, con.source])
    why = " and no short-time rating to derive it from" if mode == "derive" else ""
    return CheckResult(name, Status.SKIPPED, None, None,
                       f"contactor I2t withstand not published{why}, so this check is skipped", [con.source])


def check_cable(pack: PackSpec, fuse: Fuse, crit: Criteria) -> CheckResult:
    name = "Cable adiabatic withstand"
    if fuse.i2t_clearing is None:
        return _missing(name, "fuse total clearing I2t", fuse.source)
    limit = adiabatic_limit(pack.cable_k, pack.cable_area_mm2)
    need = fuse.i2t_clearing * crit.cable_i2t_margin
    return CheckResult(
        name, Status.PASS if limit >= need else Status.FAIL, limit, need,
        f"k2S2 = ({pack.cable_k:.0f} x {pack.cable_area_mm2:.0f})^2 = {limit:.3g} A2s; "
        f"fuse let-through {fuse.i2t_clearing:.3g} x{crit.cable_i2t_margin} = {need:.3g} A2s",
        [fuse.source])


def fuse_ib(fuse: Fuse, t_amb: float, crit: Criteria):
    """Eaton Part 1: Ib = In x Kt x Ke x Kv x Kf x Ka x Kb (Kf = 1 for DC).
    Ke = connection factor (conductor size) x enclosure factor.
    Returns (Ib, factors, why_missing)."""
    if not fuse.derate:
        return None, None, f"no temperature derating (Kt) published for {t_amb:.0f} C"
    kc = eaton.ke_connection(crit.fuse_conductor_mm2, fuse.i_rated)
    if kc is None:
        return None, None, (f"conductor {crit.fuse_conductor_mm2:.0f} mm2 is below 5 % of the "
                            f"recommended {eaton.recommended_area(fuse.i_rated):.0f} mm2")
    k = dict(kt=derate_factor(fuse.derate, t_amb), kc=kc, enc=crit.enclosure_factor,
             kv=eaton.kv(crit.air_speed), ka=eaton.ka(crit.altitude_m), kb=crit.kb)
    ib = fuse.i_rated * k["kt"] * k["kc"] * k["enc"] * k["kv"] * k["ka"] * k["kb"]
    return ib, k, None


def _ib_text(fuse, k, ib):
    return (f"Ib = {fuse.i_rated:.0f} A x Kt {k['kt']:.2f} x Ke {k['kc']:.2f} x {k['enc']:.2f} x "
            f"Kv {k['kv']:.2f} x Ka {k['ka']:.2f} x Kb {k['kb']:.2f} = {ib:.0f} A")


def check_continuous(pack: PackSpec, fuse: Fuse, con: Contactor, crit: Criteria | None = None) -> list:
    crit = crit or Criteria()
    name = "Fuse continuous (Ib, K factors)"
    ib, k, why = fuse_ib(fuse, pack.t_amb_max, crit)
    if ib is None:
        r_fuse = CheckResult(name, U, fuse.i_rated, pack.i_cont, f"{fuse.i_rated:.0f} A rating, {why}",
                             [fuse.source])
    else:
        r_fuse = CheckResult(name, Status.PASS if ib >= pack.i_cont else Status.FAIL, ib, pack.i_cont,
                             f"{_ib_text(fuse, k, ib)} at {pack.t_amb_max:.0f} C vs {pack.i_cont:.0f} A",
                             [fuse.source])
    need = crit.contactor_margin * pack.i_cont
    r_con = CheckResult("Contactor continuous", Status.PASS if con.i_cont >= need else Status.FAIL, con.i_cont, need,
                        f"rated {con.i_cont:.0f} A vs {crit.contactor_margin:.2f} x {pack.i_cont:.0f} A = {need:.0f} A",
                        [con.source])
    return [r_fuse, r_con]


def _melt_curve(fuse: Fuse):
    """(points, basis) for reading It; band = its lower (minimum time) edge."""
    if fuse.curve:
        return fuse.curve, "melting curve"
    if fuse.band:
        pts = [(i, tmin) for i, tmin, _ in fuse.band if tmin is not None]
        if len(pts) >= 2:
            return pts, "lower edge of published time band"
    return None, None


def check_fuse_overload(pack: PackSpec, fuse: Fuse, crit: Criteria) -> CheckResult:
    """Eaton Part 2: occasional overload Imax < percent factor x It(t)."""
    name = "Fuse overload (Eaton Part 2)"
    if pack.i_peak is None or pack.t_peak is None:
        return CheckResult(name, Status.SKIPPED, None, None,
                           "Peak current and duration not entered, so this check is skipped", [])
    pts, basis = _melt_curve(fuse)
    if pts is None:
        return _missing(name, "fuse time-current curve", fuse.source)
    it = melt_current(pts, pack.t_peak)
    if it is None:
        return CheckResult(name, U, None, None,
                           f"{pack.t_peak:g} s is outside the fuse curve's time range", [fuse.source])
    pf = eaton.overload_pf(crit.overload_freq, pack.t_peak)
    lim = pf * it
    kind = "overload > 1 s" if pack.t_peak > 1 else "impulse <= 1 s"
    return CheckResult(name, Status.PASS if pack.i_peak < lim else Status.FAIL, pack.i_peak, lim,
                       f"It = {it:.0f} A at {pack.t_peak:g} s ({basis}); {pf * 100:.0f} % x It = {lim:.0f} A "
                       f"({kind}, {eaton.OVERLOAD_LABEL[crit.overload_freq]}) vs peak {pack.i_peak:.0f} A",
                       [fuse.source])


def check_profile(fuse: Fuse, con: Contactor, crit: Criteria, prof, t_amb: float) -> list:
    """Load-profile checks. prof = profile.ProfileStats or None (all SKIPPED)."""
    names = ["Fuse RMS, worst window (Eaton Part 1)", "Fuse cyclic load G (Eaton Part 3)",
             "Fuse pulse ageing B (Eaton Part 3)", "Contactor RMS, worst window"]
    if prof is None:
        return [CheckResult(n, Status.SKIPPED, None, None, "no load profile entered, so this check is skipped", [])
                for n in names]
    win = f"{prof.window / 60:g} min"
    out = []
    ib, k, why = fuse_ib(fuse, t_amb, crit)
    if ib is None:
        out += [CheckResult(names[0], U, prof.rms_window, None, why, [fuse.source]),
                CheckResult(names[1], U, prof.rms, None, why, [fuse.source])]
    else:
        out.append(CheckResult(names[0], Status.PASS if prof.rms_window <= ib else Status.FAIL, prof.rms_window, ib,
                               f"worst {win} RMS {prof.rms_window:.0f} A vs Ib {ib:.0f} A", [fuse.source]))
        need = crit.cyclic_g * prof.rms
        out.append(CheckResult(names[1], Status.PASS if need <= ib else Status.FAIL, need, ib,
                               f"G {crit.cyclic_g:.2f} x RMS {prof.rms:.0f} A = {need:.0f} A vs Ib {ib:.0f} A",
                               [fuse.source]))
    pts, basis = _melt_curve(fuse)
    T_min = prof.period / 60
    B = eaton.b_factor(T_min)
    if not prof.pulses:
        out.append(CheckResult(names[2], Status.PASS, None, None,
                               "no pulses above the profile RMS (steady load)", [fuse.source]))
    elif pts is None:
        out.append(_missing(names[2], "fuse time-current curve", fuse.source))
    else:
        cands = _pulse_candidates(prof)
        worst, unread = None, []
        for i, d in cands:
            it = melt_current(pts, d)
            if it is None:
                unread.append(d); continue
            r = i / (B * it)
            if worst is None or r > worst[0]:
                worst = (r, i, d, it)
        if worst is None:
            out.append(CheckResult(names[2], U, None, None,
                                   f"pulse durations ({', '.join(f'{d:g} s' for d in unread[:3])}) outside the "
                                   f"fuse curve's time range", [fuse.source]))
        else:
            r, i, d, it = worst
            st = Status.FAIL if r >= 1 else (U if unread else Status.PASS)
            extra = f"; {len(unread)} pulse(s) outside the curve" if unread else ""
            out.append(CheckResult(names[2], st, i, B * it,
                                   f"worst pulse {i:.0f} A for {d:g} s vs B {B:.2f} x It {it:.0f} A = {B * it:.0f} A "
                                   f"(period {T_min:.1f} min, {basis}){extra}", [fuse.source]))
    need = crit.contactor_margin * prof.rms_window
    out.append(CheckResult(names[3], Status.PASS if need <= con.i_cont else Status.FAIL, need, con.i_cont,
                           f"{crit.contactor_margin:.2f} x worst {win} RMS {prof.rms_window:.0f} A = {need:.0f} A "
                           f"vs rated {con.i_cont:.0f} A", [con.source]))
    return out


def _carry(name: str, con: Contactor, i_pk: float, t_pk: float) -> CheckResult:
    """Can the closed contactor carry i_pk for t_pk? Datasheet carry points, log-log between them."""
    # a datasheet may raise the continuous rating with bigger terminal conductors: count the biggest, and
    # name the smallest conductor that carries i_pk
    rows = sorted((float(mm2), float(a)) for mm2, a in con.i_cont_conductors)
    fit = next(((mm2, a) for mm2, a in rows if a >= i_pk), None)
    if fit and fit[1] > con.i_cont:
        return CheckResult(name, Status.PASS, fit[1], i_pk,
                           f"{i_pk:.0f} A is within the {fit[1]:.0f} A continuous rating; min conductor {fit[0]:.0f} mm2 "
                           f"({con.i_cont:.0f} A with {rows[0][0]:.0f} mm2)", [con.source])
    if i_pk <= con.i_cont:
        need = f" (min conductor {fit[0]:.0f} mm2)" if fit else ""
        return CheckResult(name, Status.PASS, con.i_cont, i_pk,
                           f"{i_pk:.0f} A is within the {con.i_cont:.0f} A continuous rating{need}", [con.source])
    if not [p for p in con.overcurrent if p[1] < 1e8]:
        return CheckResult(name, U, None, i_pk, "no overcurrent ratings in datasheet", [con.source])
    cover = [(i, t) for i, t in con.overcurrent if i >= i_pk and t >= t_pk]
    if cover:
        i, t = min(cover)
        return CheckResult(name, Status.PASS, i, i_pk,
                           f"rated {i:.0f} A for {t:.0f} s covers {i_pk:.0f} A for {t_pk:.0f} s", [con.source])
    pts = sorted((i, t) for i, t in con.overcurrent if t < 1e8)
    short = [(i, t) for i, t in pts if i <= i_pk and t < t_pk]   # time only falls as current rises
    if short:
        i, t = max(short)
        return CheckResult(name, Status.FAIL, t, t_pk,
                           f"rated only {t:g} s at {i:.0f} A (at or below {i_pk:.0f} A) vs {t_pk:g} s needed", [con.source])
    t_ok = melt_time(pts, i_pk) if len(pts) >= 2 else None    # log-log between datasheet points
    if t_ok is None:
        return CheckResult(name, U, None, i_pk,
                           f"datasheet gives no rating at {i_pk:.0f} A (ratings span {pts[0][0]:.0f}-{pts[-1][0]:.0f} A), "
                           f"so {t_pk:g} s can't be confirmed", [con.source])
    return CheckResult(name, Status.PASS if t_ok >= t_pk else Status.FAIL, t_ok, t_pk,
                       f"datasheet curve allows {t_ok:.3g} s at {i_pk:.0f} A vs {t_pk:g} s needed", [con.source])


def check_peak(pack: PackSpec, con: Contactor) -> CheckResult:
    """Single assumed peak (used when no load profile is loaded)."""
    return _carry("Contactor peak overcurrent", con, pack.i_peak, pack.t_peak)


def _pulse_candidates(prof) -> list:
    """(I, t) per pulse: the run's RMS over its length, and each row inside a multi-row run."""
    out = []
    for p in prof.pulses:
        out.append((p.i_rms, p.dur))
        if len(p.segs) > 1:
            out += [(abs(i), d) for _, d, i in p.segs]
    return out


def check_contactor_pulses(con: Contactor, prof) -> CheckResult:
    """Every load-profile pulse against the contactor carry ratings; worst result reported."""
    name = "Contactor pulses (profile)"
    cands = _pulse_candidates(prof)
    if not cands:
        return CheckResult(name, Status.PASS, None, None, "no pulses above the profile RMS (steady load)", [con.source])
    rs = [(_carry(name, con, i, d), i, d) for i, d in cands]
    rank = {Status.FAIL: 0, U: 1, Status.PASS: 2}
    r, i, d = min(rs, key=lambda x: (rank[x[0].status], -x[1]))
    n_bad = sum(1 for x, _, _ in rs if x.status == r.status) if r.status != Status.PASS else 0
    more = f" ({n_bad} of {len(rs)} pulses)" if n_bad > 1 else ""
    r.detail = f"worst pulse {i:.0f} A for {d:g} s: {r.detail}{more}"
    return r


def screen_contactor(pack: PackSpec, con: Contactor) -> list:
    """Reasons a contactor is clearly undersized (below nominal). Empty = full check."""
    why = []
    if con.i_cont < pack.i_cont:
        why.append(f"continuous {con.i_cont:.0f} A < RMS {pack.i_cont:.0f} A")
    if con.v_max is not None and con.v_max < pack.v_max:
        why.append(f"voltage {con.v_max:.0f} V < {pack.v_max:.0f} V")
    return why


def screen_fuse(pack: PackSpec, fuse: Fuse) -> list:
    why = []
    if fuse.v_rated is not None and fuse.v_rated < pack.v_max:
        why.append(f"voltage {fuse.v_rated:.0f} V < {pack.v_max:.0f} V")
    if fuse.i_rated < pack.i_cont:
        why.append(f"rated {fuse.i_rated:.0f} A < RMS {pack.i_cont:.0f} A")
    return why


def check_aux_selectivity(fuse: Fuse, crit: Criteria) -> CheckResult:
    """Aux (branch) fault must clear before the main fuse melts: adiabatic, so compare I2t."""
    name = "Aux fuse selectivity (I²t)"
    if crit.aux_i2t_clearing is None:
        return CheckResult(name, Status.SKIPPED, None, None,
                           "aux fuse clearing I²t not entered, so this check is skipped", [])
    if fuse.i2t_prearc is None:
        return _missing(name, "main fuse pre-arc I²t", fuse.source)
    need = crit.aux_i2t_margin * crit.aux_i2t_clearing
    return CheckResult(name, Status.PASS if fuse.i2t_prearc >= need else Status.FAIL, fuse.i2t_prearc, need,
                       f"main pre-arc {fuse.i2t_prearc:.3g} A²s vs {crit.aux_i2t_margin:.2f} x aux clearing "
                       f"{crit.aux_i2t_clearing:.3g} A²s ({fuse.i2t_prearc / crit.aux_i2t_clearing:.1f}x)", [fuse.source])


def run_all(pack: PackSpec, fuse: Fuse, con: Contactor, crit: Criteria, prof=None) -> list:
    """All checks. Coordination runs on both breaking bases; the one not selected in the
    criteria is marked (info) and doesn't count toward the verdict."""
    res = []
    res += check_voltage(pack, fuse, con)
    res += check_breaking_capacity(pack, fuse, crit)
    for basis in ("repeatable", "one_time"):
        r = check_coordination(pack, fuse, con, replace(crit, contactor_break_basis=basis))
        if basis != crit.contactor_break_basis:
            r.name += " (info)"
        res.append(r)
    res.append(check_weld(fuse, con, crit))
    res.append(check_cable(pack, fuse, crit))
    cont = check_continuous(pack, fuse, con, crit)
    if prof is not None:                    # a load profile replaces the I max (RMS) input: its RMS checks decide
        for r in cont:
            r.name += " (info)"
    res += cont
    peak = [check_fuse_overload(pack, fuse, crit), check_peak(pack, con)]
    if prof is not None:                    # the profile's own pulses replace the single assumed peak
        for r in peak:
            r.name += " (info)"
    res += peak
    res += check_profile(fuse, con, crit, prof, pack.t_amb_max)
    if prof is not None:
        res.append(check_contactor_pulses(con, prof))
    if crit.aux_fuse:
        res.append(check_aux_selectivity(fuse, crit))
    return res
