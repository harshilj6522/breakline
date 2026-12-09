"""Precharge sizing: RC charge of the inverter DC-link capacitance through the precharge resistor.

All values at the voltage you pass in (use pack max voltage for the worst case).
  v_cap(t) = V (1 - e^(-t/RC)),  i(t) = (V/R) e^(-t/RC)
  time to fraction k:      t_k = RC ln(1/(1-k))
  energy in R up to k:     E = 1/2 C V^2 (1 - (1-k)^2)   (-> 1/2 C V^2 at full charge)
"""
from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Optional

from .models import CheckResult, Status

E12 = [1.0, 1.2, 1.5, 1.8, 2.2, 2.7, 3.3, 3.9, 4.7, 5.6, 6.8, 8.2]


@dataclass
class PrechargeResult:
    r_ohm: float          # resistor value used
    tau: float            # s, RC
    t_pre: float          # s, time to target fraction (main + contactor closes here)
    t_99: float           # s, time to 99 % (practically full charge)
    i_peak: float         # A, at the first instant (capacitor at 0 V)
    p_peak: float         # W, in the resistor at the first instant
    energy: float         # J, in the resistor per precharge, up to the target
    energy_total: float   # J, for the given number of back-to-back attempts
    dv_close: float       # V, left across the main + contactor when it closes


def nearest_e12(r: float) -> float:
    """Nearest E12 standard resistor value (log distance)."""
    d = math.floor(math.log10(r))
    cands = [m * 10 ** e for e in (d - 1, d, d + 1) for m in E12]
    return min(cands, key=lambda x: abs(math.log(x / r)))


def size_precharge(v: float, c_uF: float, target_pct: float = 95.0, t_target_ms: Optional[float] = None,
                   r_ohm: Optional[float] = None, attempts: int = 1) -> PrechargeResult:
    """Give t_target_ms to size R, or r_ohm to check a resistor you already have."""
    c = c_uF * 1e-6
    k = target_pct / 100.0
    n = math.log(1.0 / (1.0 - k))
    if r_ohm is None:
        if t_target_ms is None:
            raise ValueError("give t_target_ms (to size R) or r_ohm (to check R)")
        r_ohm = (t_target_ms * 1e-3) / (c * n)
    tau = r_ohm * c
    e = 0.5 * c * v * v * (1.0 - (1.0 - k) ** 2)
    return PrechargeResult(r_ohm=r_ohm, tau=tau, t_pre=tau * n, t_99=tau * math.log(100.0),
                           i_peak=v / r_ohm, p_peak=v * v / r_ohm, energy=e, energy_total=e * attempts,
                           dv_close=(1.0 - k) * v)


def check_precharge(res: PrechargeResult, t_max_ms: Optional[float] = None, r_energy_J: Optional[float] = None,
                    relay_current_A: Optional[float] = None) -> list:
    """Optional pass/fail checks. A blank rating skips its check."""
    out = []
    if t_max_ms is None:
        out.append(CheckResult("Precharge time", Status.SKIPPED, None, None, "no time limit entered, so this check is skipped"))
    else:
        ok = res.t_pre * 1e3 <= t_max_ms
        out.append(CheckResult("Precharge time", Status.PASS if ok else Status.FAIL, res.t_pre * 1e3, t_max_ms,
                               f"reaches target in {res.t_pre * 1e3:.0f} ms vs limit {t_max_ms:.0f} ms"))
    if r_energy_J is None:
        out.append(CheckResult("Resistor pulse energy", Status.SKIPPED, None, None, "resistor energy rating not entered, so this check is skipped"))
    else:
        ok = res.energy_total <= r_energy_J
        out.append(CheckResult("Resistor pulse energy", Status.PASS if ok else Status.FAIL, res.energy_total, r_energy_J,
                               f"{res.energy_total:.1f} J per precharge sequence vs rating {r_energy_J:.1f} J"))
    if relay_current_A is None:
        out.append(CheckResult("Precharge relay current", Status.SKIPPED, None, None, "relay current rating not entered, so this check is skipped"))
    else:
        ok = res.i_peak <= relay_current_A
        out.append(CheckResult("Precharge relay current", Status.PASS if ok else Status.FAIL, res.i_peak, relay_current_A,
                               f"peak {res.i_peak:.2f} A vs relay rating {relay_current_A:.1f} A"))
    return out
