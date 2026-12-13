"""Builds the sample load profiles in site/samples/ from public data and a vehicle model.

Public data (stored in scripts/data/):
  - EPA dynamometer schedules UDDS (city), HWFET (highway) and US06 (aggressive): speed every second.
  - The SAE J2807 Davis Dam grade (AZ-68, 11.4 mi to Union Pass): USGS elevation every 100 m.

No carmaker publishes battery current logs, so the current is modelled: road load (grade, rolling,
aero, acceleration) -> wheel power -> battery power (drive efficiency, regen limit, aux loads) ->
pack current through the reference pack's internal resistance. The vehicle is a generic EV pickup,
not any real model. Run: python3 scripts/build_sample_profiles.py
"""
from __future__ import annotations

import json
import math
from pathlib import Path

ROOT = Path(__file__).resolve().parent
OUT = ROOT.parent / "site" / "samples"
G, MPH = 9.81, 0.44704

# Reference 400 V pack (site/app/library.json): open-circuit 400 V, 35 mOhm.
V_OC, R_PACK = 400.0, 0.035
I_MAX = 700.0          # pack discharge limit (A): the reference pack's peak
P_REGEN_MAX = 120e3    # regen limit at the battery (W)
ETA_DRIVE, ETA_REGEN = 0.88, 0.85
ROT = 1.05             # rotating-mass factor

TRUCK = dict(mass=3250.0, cda=1.45, crr=0.009)                   # EV pickup + driver
TOWING = dict(mass=3250.0 + 3600.0, cda=2.6, crr=0.0095)         # + 3.6 t (8,000 lb) travel trailer


def pack_current(p_batt: float) -> float:
    """Current that delivers p_batt (W) at the terminals: V_oc*I - R*I^2 = P (negative = charging)."""
    disc = V_OC * V_OC - 4 * R_PACK * p_batt
    if disc < 0:   # beyond the pack's maximum power point
        return V_OC / (2 * R_PACK)
    return (V_OC - math.sqrt(disc)) / (2 * R_PACK)


def battery_power(f_wheel: float, v: float, aux: float) -> float:
    p = f_wheel * v
    p = p / ETA_DRIVE if p >= 0 else max(p * ETA_REGEN, -P_REGEN_MAX)   # extra braking goes to the friction brakes
    return p + aux


def road_force(veh: dict, v: float, grade: float, rho: float) -> float:
    th = math.atan(grade)
    return (veh["mass"] * G * (math.sin(th) + veh["crr"] * math.cos(th))
            + 0.5 * rho * veh["cda"] * v * v)


def read_epa(name: str) -> list[float]:
    """Speeds (m/s) from an EPA schedule file: two numeric columns, time and mph."""
    out = []
    for line in (ROOT / "data" / "epa" / name).read_text().splitlines():
        parts = line.replace('"', "").split()
        if len(parts) >= 2:
            try:
                float(parts[0]); out.append(float(parts[1]) * MPH)
            except ValueError:
                continue
    return out


def epa_mixed() -> tuple[list[float], list[str]]:
    """No trailer, flat road: UDDS city, then HWFET highway, then US06 aggressive, 30 s stops between."""
    rho, aux = 1.18, 1500.0   # 25 C air, light HVAC
    speeds: list[float] = []
    for name in ("uddscol.txt", "hwycol.txt", "us06col.txt"):
        speeds += read_epa(name) + [0.0] * 30
    cur = []
    for k, v in enumerate(speeds):
        a = (speeds[k + 1] - v) if k + 1 < len(speeds) else 0.0
        f = road_force(TRUCK, v, 0.0, rho) * (v > 0.05) + ROT * TRUCK["mass"] * a
        cur.append(min(pack_current(battery_power(f, v, aux)), I_MAX))
    notes = ["Everyday driving, no trailer, flat road, 25 C",
             "Speed: EPA UDDS (city, 1369 s), HWFET (highway, 765 s), US06 (aggressive, 600 s), 30 s stops between",
             f"Vehicle: generic EV pickup {TRUCK['mass']:.0f} kg, CdA {TRUCK['cda']} m2, Crr {TRUCK['crr']}, 1.5 kW aux"]
    return cur, notes


def davis_dam() -> tuple[list[float], list[str]]:
    """Towing up the J2807 Davis Dam grade at up to 55 mph in 100 F heat with the AC on, then back down."""
    data = json.loads((ROOT / "data" / "davis_dam_elevation.json").read_text())["distance_m_elevation_m"]
    xs, zs = [d for d, _ in data], [z for _, z in data]
    # smooth over 300 m so 100 m survey noise doesn't show up as fake grade spikes
    zs = [sum(zs[max(0, i - 1):i + 2]) / len(zs[max(0, i - 1):i + 2]) for i in range(len(zs))]
    L = xs[-1]

    def grade_at(s: float) -> float:
        s = min(max(s, 0.0), L - 1e-6)
        i = min(int(s // 100), len(xs) - 2)
        return (zs[i + 1] - zs[i]) / (xs[i + 1] - xs[i])

    rho, aux = 1.12, 7000.0   # 38 C air; AC on full (J2807) plus 1 kW for the rest of the truck
    veh, m = TOWING, TOWING["mass"]
    v_set, a_max, a_brake = 55 * MPH, 1.0, 1.2
    cur: list[float] = []

    def idle(n: int) -> None:
        cur.extend([pack_current(aux)] * n)

    def drive(direction: int) -> None:
        """direction +1 climbs from the start, -1 descends from Union Pass."""
        s, v = (0.0, 0.0) if direction > 0 else (L, 0.0)
        while (s < L) if direction > 0 else (s > 0):
            remaining = (L - s) if direction > 0 else s
            grade = direction * grade_at(s)
            f_road = road_force(veh, max(v, 0.1), grade, rho)
            target = min(v_set, math.sqrt(2 * a_brake * remaining))   # ease to a stop at the end
            a_want = max(min(target - v, a_max), -a_brake)
            f_want = f_road + ROT * m * a_want
            # traction is limited by the pack current limit
            p_lim = (V_OC * I_MAX - R_PACK * I_MAX ** 2 - aux) * ETA_DRIVE
            f = min(f_want, p_lim / max(v, 1.0))
            a = (f - f_road) / (ROT * m)
            cur.append(min(pack_current(battery_power(f, max(v, 0.0), aux)), I_MAX))
            v = max(v + a, 0.0)
            s += direction * v
            if v < 0.05 and remaining < 1.0:
                break

    idle(60)
    drive(+1)
    idle(120)   # turn around at Union Pass
    drive(-1)
    idle(60)
    climb = zs[-1] - zs[0]
    notes = ["Towing up the SAE J2807 Davis Dam grade, then back down (regen), 38 C (100 F), AC on full",
             f"Route: AZ-68, {L / 1609.34:.1f} mi ending at Union Pass, {climb:.0f} m climb (USGS elevation every 100 m)",
             f"Vehicle: generic EV pickup + 8,000 lb trailer, {m:.0f} kg, CdA {veh['cda']} m2, Crr {veh['crr']}, up to 55 mph, 7 kW aux"]
    return cur, notes


def write(name: str, cur: list[float], notes: list[str]) -> None:
    rms = math.sqrt(sum(i * i for i in cur) / len(cur))
    best = max(math.sqrt(sum(i * i for i in cur[k:k + 600]) / 600) for k in range(0, max(1, len(cur) - 599)))
    head = ["# Breakline sample load profile (modelled from public data, not a real vehicle log)"]
    head += [f"# {n}" for n in notes]
    head += [f"# Pack: reference 400 V, 35 mOhm; discharge limit {I_MAX:.0f} A, regen limit {P_REGEN_MAX / 1e3:.0f} kW",
             f"# Duration {len(cur)} s; RMS {rms:.0f} A; worst 10 min RMS {best:.0f} A; peak {max(cur):.0f} A; min {min(cur):.0f} A (negative = regen)",
             "# Built by scripts/build_sample_profiles.py", "time_s,current_A"]
    rows = [f"{k},{c:.1f}" for k, c in enumerate(cur)] + [f"{len(cur)},{cur[-1]:.1f}"]   # last time ends the profile
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / name).write_text("\n".join(head + rows) + "\n")
    print(f"{name}: {len(cur)} s, RMS {rms:.0f} A, worst 10 min {best:.0f} A, peak {max(cur):.0f} A, min {min(cur):.0f} A")


if __name__ == "__main__":
    write("davis-dam-towing.csv", *davis_dam())
    write("everyday-epa-city-highway-us06.csv", *epa_mixed())
