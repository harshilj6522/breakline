"""Eaton Bussmann fuse dimensioning: K factors (Part 1), overloads (Part 2) and
cyclic loading / ageing (Part 3).

Sources (digitized from the figures; read to about +/-0.01):
  * Eaton Bussmann series high speed fuses application guide BR132015EN, pp. 14-17
  * Eaton Bussmann series EV fuse catalogue EMOB0062, Appendix 1, pp. 83-84
"""
from __future__ import annotations

import math

J_RECOMMENDED = 1.3          # A/mm^2 conductor current density at the fuse terminals (IEC 60269-4: 1.0-1.6)

# EV catalogue Fig. 3: thermal connection factor Ke vs % of recommended conductor size
KE_CONNECTION = [(5, 0.50), (7, 0.62), (10, 0.70), (15, 0.78), (20, 0.83), (30, 0.90), (40, 0.94),
                 (50, 0.965), (60, 0.98), (70, 0.99), (80, 0.995), (100, 1.0)]
# Application guide Fig. 8: cyclic pulse factor B vs period T in minutes (log T axis)
B_CURVE = [(1, 0.22), (10, 0.25), (120, 0.56), (1000, 0.64)]
# Application guide Fig. 5: Imax < factor x It, by frequency; (overload > 1 s, impulse <= 1 s)
OVERLOAD_PF = {"monthly": (0.80, 0.70), "weekly": (0.70, 0.60), "daily": (0.60, 0.50)}
OVERLOAD_LABEL = {"monthly": "less than once a month", "weekly": "less than twice a week",
                  "daily": "several times a day"}


def _lin(pts, x):
    if x <= pts[0][0]:
        return pts[0][1]
    if x >= pts[-1][0]:
        return pts[-1][1]
    for (x0, y0), (x1, y1) in zip(pts, pts[1:]):
        if x0 <= x <= x1:
            return y0 + (y1 - y0) * (x - x0) / (x1 - x0)
    return pts[-1][1]


def recommended_area(i_n: float) -> float:
    """Recommended conductor cross-section at the fuse, mm^2 = In / 1.3 A/mm^2."""
    return i_n / J_RECOMMENDED


def ke_connection(area_mm2: float | None, i_n: float) -> float | None:
    """Ke from conductor size. Blank area = recommended size assumed (1.0).
    Below 5 % of the recommended size the curve has no value: None."""
    if area_mm2 is None:
        return 1.0
    pct = 100.0 * area_mm2 / recommended_area(i_n)
    if pct < KE_CONNECTION[0][0]:
        return None
    return _lin(KE_CONNECTION, pct)


def kv(air_speed: float) -> float:
    """Cooling air factor: 1 + 0.05 per m/s, capped at 1.25 from 5 m/s."""
    return min(1.0 + 0.05 * max(air_speed, 0.0), 1.25)


def ka(altitude_m: float) -> float:
    """Altitude factor: 0.5 % less per 100 m above 2000 m."""
    return 1.0 if altitude_m <= 2000 else 1.0 - 0.005 * (altitude_m - 2000) / 100.0


def b_factor(period_min: float) -> float:
    """Cyclic pulse factor B from Fig. 8, log-interpolated on T; clamped to the chart ends."""
    pts = [(math.log10(t), b) for t, b in B_CURVE]
    return _lin(pts, math.log10(max(period_min, 1e-9)))


def overload_pf(freq: str, t: float) -> float:
    """Part 2 percent factor (as a fraction) for an overload of duration t seconds."""
    hi, imp = OVERLOAD_PF[freq]
    return hi if t > 1.0 else imp
