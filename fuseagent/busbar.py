"""Busbar thermal model: steady state, transient over a load profile, and short-circuit
adiabatic withstand (IEC 60949 K). Lumped: one temperature along the bar.

Heat loss is the Melsom & Booth empirical rating (CDA; Schneider MV design guide):
  I = K * 24.9 (th - thn)^0.61 S^0.5 p^0.39 / sqrt(rho20 [1 + alpha (th - 20)])   (S cm2, p cm, rho uOhm cm)
At balance I^2 rho/S equals the loss, so the loss per metre is K^2 * 0.0620 * dT^1.22 * p^0.78 W/m
(24.9^2 uW/cm = 0.0620 W/m), independent of rho. Using that loss in the heat balance makes the
steady temperature match Melsom & Booth exactly and gives the transient the same cooling."""
from __future__ import annotations

import math
from dataclasses import dataclass

MB_C = 24.9 ** 2 * 1e-4       # W/m per (K^1.22 cm^0.78): Melsom & Booth loss constant
# rho20 (ohm m) and alpha as Melsom & Booth use them; density (kg/m^3), c_p (J/kg K),
# IEC 60949 K (A s^0.5/mm^2), beta (degC)
MATERIALS = {
    "Cu": dict(name="Copper", rho20=1.83e-8, alpha=0.004, dens=8960, cp=385, K=226, beta=234.5),
    "Al": dict(name="Aluminium", rho20=2.90e-8, alpha=0.004, dens=2703, cp=897, K=148, beta=228.0),
}
# k1 for 2 or 3 bars spaced one thickness apart, vs e/a = thickness/width (Schneider table)
K1_EA = [0.05, 0.06, 0.08, 0.10, 0.12, 0.14, 0.16, 0.18, 0.20]
K1 = {2: [1.63, 1.73, 1.76, 1.80, 1.83, 1.85, 1.87, 1.89, 1.91],
      3: [2.40, 2.45, 2.50, 2.55, 2.60, 2.63, 2.65, 2.68, 2.70]}


@dataclass
class Bar:
    mat: str = "Cu"
    width_mm: float = 30.0
    thick_mm: float = 5.0
    n: int = 1                 # parallel bars, 1-3
    stacked: bool = False      # touching: one solid bar n*t thick; spaced: one thickness apart (k1 table)
    length_mm: float = 300.0
    k2: float = 1.0            # surface: bare 1, painted 1.15
    k3: float = 1.0            # position: edge-mounted 1, one flat 0.95, several flat 0.75
    k4: float = 0.8            # place: calm indoor 1, outdoor 1.2, non-ventilated enclosure 0.8

    @property
    def area_mm2(self):
        return self.n * self.width_mm * self.thick_mm

    @property
    def bar_perimeter_cm(self):
        """Perimeter of one Melsom & Booth bar (a stacked pack counts as one bar)."""
        t = self.thick_mm * (self.n if self.stacked else 1)
        return 2 * (self.width_mm + t) / 10


def k1(bar: Bar) -> float | None:
    """None when spaced bars fall outside the table (n > 3 or e/a outside 0.05-0.20)."""
    if bar.n == 1 or bar.stacked:
        return 1.0
    ea = bar.thick_mm / bar.width_mm
    if bar.n not in K1 or not K1_EA[0] <= ea <= K1_EA[-1]:
        return None
    for (a0, y0), (a1, y1) in zip(zip(K1_EA, K1[bar.n]), zip(K1_EA[1:], K1[bar.n][1:])):
        if a0 <= ea <= a1:
            return y0 + (y1 - y0) * (ea - a0) / (a1 - a0)


def big_k(bar: Bar) -> float | None:
    """K = k1 k2 k3 k4 k5 k6; k5 = 1 (no forced air), k6 = 1 (DC)."""
    a = k1(bar)
    return None if a is None else a * bar.k2 * bar.k3 * bar.k4


def mb_current(bar: Bar, t_cond: float, t_amb: float) -> float:
    """Melsom & Booth permissible current for conductor temperature t_cond, A (all bars)."""
    m = MATERIALS[bar.mat]
    s_cm2 = bar.area_mm2 / 100 / (1 if bar.stacked else bar.n)          # one bar
    rho = m["rho20"] * 1e8 * (1 + m["alpha"] * (t_cond - 20))           # uOhm cm
    return big_k(bar) * 24.9 * (t_cond - t_amb) ** 0.61 * s_cm2 ** 0.5 * bar.bar_perimeter_cm ** 0.39 / math.sqrt(rho)


def rho(bar: Bar, T: float) -> float:
    m = MATERIALS[bar.mat]
    return m["rho20"] * (1 + m["alpha"] * (T - 20.0))


def resistance(bar: Bar, T: float) -> float:
    """Ohm over the bar length at temperature T."""
    return rho(bar, T) * (bar.length_mm / 1e3) / (bar.area_mm2 * 1e-6)


def _loss(bar, T, Ta):
    """Melsom & Booth heat loss per metre, W/m (all bars)."""
    n_mb = 1 if bar.stacked else bar.n
    return big_k(bar) ** 2 * MB_C * max(T - Ta, 0.0) ** 1.22 * bar.bar_perimeter_cm ** 0.78 / n_mb


def _net(bar, I, T, Ta):
    """Heat balance per metre, W/m: I^2 rho/S - Melsom & Booth loss."""
    return I * I * rho(bar, T) / (bar.area_mm2 * 1e-6) - _loss(bar, T, Ta)


def steady_temp(bar: Bar, I: float, Ta: float, t_max_search: float = 1000.0) -> float | None:
    """Steady conductor temperature, degC. None = no balance below t_max_search (runaway)."""
    if _net(bar, I, t_max_search, Ta) > 0:
        return None
    lo, hi = Ta, t_max_search
    for _ in range(80):
        mid = 0.5 * (lo + hi)
        if _net(bar, I, mid, Ta) > 0:
            lo = mid
        else:
            hi = mid
    return 0.5 * (lo + hi)


def thermal_tau(bar: Bar, T: float, Ta: float) -> float:
    """Thermal time constant, s: rho_m c_p S / (dLoss/dT), slope of the Melsom & Booth loss at T."""
    m = MATERIALS[bar.mat]
    dT = max(T - Ta, 1.0)
    return m["dens"] * m["cp"] * bar.area_mm2 * 1e-6 / (1.22 * _loss(bar, Ta + dT, Ta) / dT)


def transient(bar: Bar, segs, Ta: float, max_cycles: int = 2000, tol: float = 0.05):
    """Temperature over the repeating profile until cycles repeat (periodic steady state).
    Returns (times, temps) of the last cycle, peak temperature, cycles run.
    cycles == max_cycles means the temperature never settled: don't trust the peak."""
    m = MATERIALS[bar.mat]
    S = bar.area_mm2 * 1e-6
    cap = m["dens"] * m["cp"] * S                          # J/K per metre
    tau = thermal_tau(bar, Ta + 30, Ta)
    period = sum(d for d, _ in segs)
    # start at the steady temperature for the profile RMS, not ambient: when tau >> period,
    # warming up from ambient takes far more cycles than max_cycles allows
    rms = math.sqrt(sum(I * I * d for d, I in segs) / period)
    T = steady_temp(bar, rms, Ta)
    if T is None:
        T = Ta
    prev_end = None
    for cyc in range(max_cycles):
        ts, Ts, t = [0.0], [T], 0.0
        for d, I in segs:
            n = max(1, math.ceil(d / (tau / 200)))
            dt = d / n
            for _ in range(n):
                T += dt * _net(bar, I, T, Ta) / cap
                t += dt
            ts.append(t); Ts.append(T)
        # remaining approach to the periodic state is about (change per cycle) x tau / period
        if prev_end is not None and abs(T - prev_end) * max(1.0, tau / period) < tol:
            return ts, Ts, max(Ts), cyc + 1
        prev_end = T
    return ts, Ts, max(Ts), max_cycles


def adiabatic_k(mat: str, t_init: float, t_final: float) -> float:
    """IEC 60949: K = K0 sqrt(ln((tf + beta)/(ti + beta))), A s^0.5 / mm^2."""
    m = MATERIALS[mat]
    return m["K"] * math.sqrt(math.log((t_final + m["beta"]) / (t_init + m["beta"])))


def adiabatic_limit(bar: Bar, t_init: float, t_final: float) -> float:
    """Short-circuit I^2t the bar can absorb from t_init to t_final, A^2 s: K^2 S^2."""
    return (adiabatic_k(bar.mat, t_init, t_final) * bar.area_mm2) ** 2
