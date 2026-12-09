"""Pure calculations. No component data, no pass/fail logic."""
from __future__ import annotations

import math


def fault_current(v_max: float, r_pack: float, r_ext: float) -> float:
    """Prospective bolted short-circuit current, A: I = V / (R_pack + R_ext)."""
    return v_max / (r_pack + r_ext)


def time_constant(l_loop: float, r_pack: float, r_ext: float) -> float:
    """Loop time constant, s: tau = L / R."""
    return l_loop / (r_pack + r_ext)


def adiabatic_limit(k: float, area_mm2: float) -> float:
    """Conductor I^2t withstand, A^2 s: k^2 S^2 (IEC 60364-5-54 adiabatic method)."""
    return (k * area_mm2) ** 2


def melt_time(curve: list, current: float) -> float | None:
    """Melting time at a current, by log-log interpolation of [[A, s]] points.
    Returns None outside the curve's range (never extrapolates)."""
    pts = sorted((float(i), float(t)) for i, t in curve)
    if not pts or current < pts[0][0] or current > pts[-1][0]:
        return None
    for (i0, t0), (i1, t1) in zip(pts, pts[1:]):
        if i0 <= current <= i1:
            if i1 == i0:
                return t0
            f = (math.log(current) - math.log(i0)) / (math.log(i1) - math.log(i0))
            return math.exp(math.log(t0) + f * (math.log(t1) - math.log(t0)))
    return pts[-1][1]


def melt_current(curve: list, t: float) -> float | None:
    """Melting current It for a melting time t: the melt_time curve read the other way
    (log-log). None outside the curve's time range (never extrapolates)."""
    pts = sorted((float(i), float(tt)) for i, tt in curve)
    if not pts:
        return None
    ts = [x[1] for x in pts]
    if t > max(ts) or t < min(ts):
        return None
    for (i0, t0), (i1, t1) in zip(pts, pts[1:]):
        if min(t0, t1) <= t <= max(t0, t1):
            if t1 == t0:
                return i0
            f = (math.log(t) - math.log(t0)) / (math.log(t1) - math.log(t0))
            return math.exp(math.log(i0) + f * (math.log(i1) - math.log(i0)))
    return None


def band_min_time(band: list, current: float) -> float | None:
    """Lower edge of a min/max time band at a current, log-log interpolated
    between the band's published minimum times. None outside the band."""
    pts = sorted((float(i), float(tmin)) for i, tmin, _ in band if tmin is not None)
    return melt_time(pts, current) if len(pts) >= 2 else None


def derate_factor(table: dict, ambient: float) -> float:
    """Linear interpolation in a {degC: factor} table, clamped at the ends."""
    if not table:
        return 1.0
    pts = sorted((float(t), f) for t, f in table.items())
    if ambient <= pts[0][0]:
        return pts[0][1]
    if ambient >= pts[-1][0]:
        return pts[-1][1]
    for (t0, f0), (t1, f1) in zip(pts, pts[1:]):
        if t0 <= ambient <= t1:
            return f0 + (f1 - f0) * (ambient - t0) / (t1 - t0)
    return pts[-1][1]
