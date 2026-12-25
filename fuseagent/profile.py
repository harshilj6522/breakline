"""Load profile: a repeating list of (duration s, current A) segments."""
from __future__ import annotations

import bisect
import math
from dataclasses import dataclass, field


@dataclass
class Pulse:
    start: float               # s from profile start
    dur: float                 # s
    i_rms: float               # A, RMS over the pulse
    i_max: float               # A
    segs: list = field(default_factory=list)   # [(start, dur, I)] inside the pulse


@dataclass
class ProfileStats:
    period: float              # s, T
    rms: float                 # A, RMS over one period
    rms_window: float          # A, worst RMS over any window (default 600 s, periodic)
    window: float              # s
    peak: float                # A
    mean: float                # A, mean of |I|
    pulses: list               # [Pulse]: runs of segments above the period RMS
    i_hi: float = 0.0          # A, 95th percentile of the 60 s RMS (cyclic swing, top)
    i_lo: float = 0.0          # A, 5th percentile of the 60 s RMS (cyclic swing, bottom)

SWING_WINDOW = 60.0            # s, about how fast a large fuse element heats and cools


def from_time_series(points) -> list:
    """[(t, I), ...] with I held from t until the next t -> [(dur, I)]. Last point ends the profile."""
    pts = sorted((float(t), float(i)) for t, i in points)
    return [(t1 - t0, i0) for (t0, i0), (t1, _) in zip(pts, pts[1:]) if t1 > t0]


def stats(segs, window: float = 600.0) -> ProfileStats:
    segs = [(float(d), float(i)) for d, i in segs if d > 0]
    if not segs:
        raise ValueError("empty profile")
    T = sum(d for d, _ in segs)
    b = [0.0]; F = [0.0]
    for d, i in segs:
        b.append(b[-1] + d); F.append(F[-1] + i * i * d)
    rms = math.sqrt(F[-1] / T)

    def Fp(t):                               # periodic cumulative integral of I^2
        k = math.floor(t / T); r = t - k * T
        j = min(max(bisect.bisect_right(b, r) - 1, 0), len(segs) - 1)
        return k * F[-1] + F[j] + segs[j][1] ** 2 * (r - b[j])

    W = window
    best = 0.0
    for s in set(b[:-1]) | {(x - W) % T for x in b[:-1]}:
        best = max(best, (Fp(s + W) - Fp(s)) / W)
    pulses, cur = [], None
    for (d, i), t0 in zip(segs, b):
        if abs(i) > rms:
            if cur is None:
                cur = Pulse(t0, 0.0, 0.0, 0.0, [])
            cur.segs.append((t0, d, i)); cur.dur += d; cur.i_max = max(cur.i_max, abs(i))
        elif cur is not None:
            pulses.append(cur); cur = None
    if cur is not None:
        pulses.append(cur)
    # the profile repeats: a pulse running off the end continues into the one at t = 0
    if len(pulses) > 1 and pulses[0].start == 0 and abs(segs[-1][1]) > rms:
        last, first = pulses.pop(), pulses.pop(0)
        last.segs += first.segs; last.dur += first.dur; last.i_max = max(last.i_max, first.i_max)
        pulses.insert(0, last)
    for p in pulses:
        p.i_rms = math.sqrt(sum(i * i * d for _, d, i in p.segs) / p.dur)
    Ws = min(SWING_WINDOW, T); n = min(20000, max(200, math.ceil(T)))
    iw = sorted(math.sqrt(max(0.0, Fp(k * T / n) - Fp(k * T / n - Ws)) / Ws) for k in range(n))
    pc = lambda q: iw[min(n - 1, math.floor(q * n))]
    return ProfileStats(T, rms, math.sqrt(best), W, max(abs(i) for _, i in segs),
                        sum(abs(i) * d for d, i in segs) / T, pulses, pc(0.95), pc(0.05))


def cyclic_g(prof: ProfileStats, ib: float):
    """Breakline's estimate: G = 1.25 (steady load) + 0.35 x share of the fuse's allowed heating that cycles, max 1.6."""
    s = min(1.0, max(0.0, (prof.i_hi ** 2 - prof.i_lo ** 2) / ib ** 2))
    return s, 1.25 + 0.35 * s
