"""Screen the fuse and contactor libraries against the reference pack, run every check on
each surviving pair, and draw one curve chart per pair into plots/.

Usage:  python run_check.py            (repeatable breaking rating counts)
        python run_check.py --one-time (one-time cut-off rating counts)
"""
import re
import sys
from pathlib import Path

from fuseagent.checks import run_all, screen_contactor, screen_fuse
from fuseagent.library import load_components, load_pack
from fuseagent.models import Status
from fuseagent.plot import plot_pair

OUT = Path(__file__).resolve().parent / "plots"


def verdict(results):
    counted = [r for r in results if "(info)" not in r.name]
    if any(r.status == Status.FAIL for r in counted):
        return "FAIL"
    if any(r.status == Status.UNVERIFIED for r in counted):
        return "UNVERIFIED"
    return "PASS"


def screen(title, items, fn):
    print(title)
    kept = []
    for x in items:
        why = fn(x)
        print(f"  {'keep' if not why else 'drop':<5} {x.maker:<15} {x.part:<24} {'; '.join(why)}")
        if not why:
            kept.append(x)
    print()
    return kept


def main():
    pack, crit = load_pack()
    if "--one-time" in sys.argv:
        crit.contactor_break_basis = "one_time"
    fuses, cons = load_components()
    OUT.mkdir(exist_ok=True)

    print(f"{pack.name}: {pack.v_min:.0f}-{pack.v_max:.0f} V (nom {pack.v_nom:.0f} V), "
          f"{pack.i_cont:.0f} A continuous RMS, "
          f"peak {pack.i_peak:.0f} A for {pack.t_peak:.0f} s")
    print(f"Checks use the worst case: {pack.v_max:.0f} V and {pack.i_cont:.0f} A. "
          f"Contactor breaking basis that counts: {crit.contactor_break_basis}\n")

    fs = screen("Screening fuses", fuses.values(), lambda f: screen_fuse(pack, f))
    cs = screen("Screening contactors", cons.values(), lambda c: screen_contactor(pack, c))

    summary = []
    for fuse in fs:
        for con in cs:
            print(f"=== {fuse.part} + {con.part}")
            results = run_all(pack, fuse, con, crit)
            for r in results:
                print(f"  {r.status.value:<10} {r.name:<44} {r.detail}")
            v = verdict(results)
            name = re.sub(r"[^A-Za-z0-9]+", "_", f"{fuse.part}__{con.part}").strip("_") + ".png"
            plot_pair(pack, fuse, con, v, str(OUT / name))
            summary.append((v, fuse.part, con.part, name))
            print(f"  -> overall {v}   chart: plots/{name}\n")

    print("Summary")
    for v, f, c, _ in summary:
        print(f"  {v:<10} {f} + {c}")


if __name__ == "__main__":
    main()
