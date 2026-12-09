"""One log-log chart per fuse/contactor pair: the curves an engineer lays over each other
to make the call. Everything drawn comes from the library data; nothing is invented."""
from __future__ import annotations

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

from .calcs import adiabatic_limit, fault_current
from .checks import _rating_at
from .models import Contactor, Fuse, PackSpec

C_FUSE, C_CON, C_CABLE, C_OP, C_GAP = "#1f5fa8", "#d1641a", "#6b6b6b", "#1a1a1a", "#e8b4b4"


def plot_pair(pack: PackSpec, fuse: Fuse, con: Contactor, verdict: str, path: str) -> str:
    fig, ax = plt.subplots(figsize=(10, 7.5))
    ax.set_xscale("log"); ax.set_yscale("log")
    ax.set_xlim(100, 100_000); ax.set_ylim(1e-4, 1e4)

    # Fuse: melting curve, or the published min/max band
    if fuse.curve:
        xs, ys = zip(*sorted(fuse.curve))
        ax.plot(xs, ys, color=C_FUSE, lw=2.4, label=f"{fuse.part} melting curve")
    elif fuse.band:
        for i, tmin, tmax in fuse.band:
            lo, hi = tmin or 1e-4, tmax or 1e4
            ax.plot([i, i], [lo, hi], color=C_FUSE, lw=6, alpha=0.35, solid_capstyle="butt")
        pts_min = [(i, t) for i, t, _ in fuse.band if t]
        pts_max = [(i, t) for i, _, t in fuse.band if t]
        ax.plot(*zip(*pts_min), color=C_FUSE, lw=1.6, ls="--", label=f"{fuse.part} band, min time")
        ax.plot(*zip(*pts_max), color=C_FUSE, lw=1.6, ls=":", label=f"{fuse.part} band, max time")
    if fuse.i_min_break:
        ax.axvline(fuse.i_min_break, color=C_FUSE, ls="-.", lw=1.2,
                   label=f"Fuse min breaking current {fuse.i_min_break:.0f} A")

    # Contactor: what it can carry, and where it can still break at V max
    pts = sorted((i, min(t, 1e4)) for i, t in con.overcurrent)
    if pts:
        steps_x, steps_y = [], []
        for i, t in pts:
            steps_x += [i, i]; steps_y += [steps_y[-1] if steps_y else 1e4, t]
        ax.plot(steps_x, steps_y, color=C_CON, lw=2.2, drawstyle="default",
                label=f"{con.part} carry limit (datasheet points)")
        ax.scatter([i for i, _ in pts], [t for _, t in pts], color=C_CON, zorder=5, s=22)
    else:
        ax.axvline(con.i_cont, color=C_CON, lw=2.2, label=f"{con.part} continuous {con.i_cont:.0f} A")
    rep = _rating_at(con.break_repeatable, pack.v_max)
    one = _rating_at(con.break_one_time, pack.v_max)
    for r, ls, txt in ((rep, "--", "repeatable break"), (one, ":", "one-time break")):
        if r:
            ax.axvline(r.current, color=C_CON, ls=ls, lw=1.6,
                       label=f"Contactor {txt} {r.current:.0f} A @ {r.voltage:.0f} V")

    # Coordination gap: currents the contactor can't break and the fuse won't clear
    if fuse.i_min_break and rep and rep.current < fuse.i_min_break:
        ax.axvspan(rep.current, fuse.i_min_break, color=C_GAP, alpha=0.45,
                   label="Gap vs repeatable break")

    # Cable adiabatic limit, valid for short faults only (t <= 5 s)
    k2s2 = adiabatic_limit(pack.cable_k, pack.cable_area_mm2)
    i_lo = (k2s2 / 5) ** 0.5
    xs = [i_lo * (100_000 / i_lo) ** (n / 40) for n in range(41)]
    ax.plot(xs, [k2s2 / x**2 for x in xs], color=C_CABLE, lw=1.4,
            label=f"Cable {pack.cable_area_mm2:.0f} mm² limit k²S²/I²")

    # Operating points
    ax.axvline(pack.i_cont, color="#5a9a5a", lw=2, alpha=0.6, label=f"Continuous RMS {pack.i_cont:.0f} A")
    ax.scatter([pack.i_peak], [pack.t_peak], marker="D", color=C_OP, s=60, zorder=6,
               label=f"Peak {pack.i_peak:.0f} A for {pack.t_peak:.0f} s")
    i_sc = fault_current(pack.v_max, pack.r_pack, pack.r_ext)
    ax.axvline(i_sc, color=C_OP, lw=1.4, label=f"Prospective fault {i_sc/1e3:.1f} kA")
    ax.axvline(fuse.breaking_capacity, color=C_FUSE, lw=1, ls=(0, (1, 3)),
               label=f"Fuse breaking capacity {fuse.breaking_capacity/1e3:.0f} kA")

    ax.grid(which="major", color="#bbbbbb", lw=0.8)
    ax.grid(which="minor", color="#e3e3e3", lw=0.5)
    ax.set_xlabel("Current (A)")
    ax.set_ylabel("Time (s)")
    ax.set_title(f"{fuse.part} + {con.part}  |  {pack.name}, {pack.v_max:.0f} V max  |  {verdict}",
                 fontsize=11)
    ax.legend(fontsize=7.5, loc="upper right", framealpha=0.95)
    note = "Fuse curve digitized from the catalog chart" if fuse.curve else \
           "PEC publishes only a time band, not a full curve"
    fig.text(0.01, 0.005, note + ". Data sources are listed in data/components.json.", fontsize=7, color="#555")
    fig.tight_layout()
    fig.savefig(path, dpi=150)
    plt.close(fig)
    return path
