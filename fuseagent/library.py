"""Load the pack, criteria and component library from JSON."""
from __future__ import annotations
import json
from pathlib import Path

from .models import Contactor, Criteria, Fuse, PackSpec, Rating

DATA = Path(__file__).resolve().parent.parent / "data"


def load_pack(path=DATA / "reference_design.json") -> tuple[PackSpec, Criteria]:
    d = json.loads(Path(path).read_text(encoding="utf-8"))
    from dataclasses import fields
    known = {f.name for f in fields(Criteria)}
    crit = {k: v for k, v in d.get("criteria", {}).items() if k in known}
    return PackSpec(**d["pack"]), Criteria(**crit)


def load_components(path=DATA / "components.json") -> tuple[dict, dict]:
    d = json.loads(Path(path).read_text(encoding="utf-8"))
    fuses = {f["part"]: Fuse(**f) for f in d["fuses"]}
    cons = {}
    for c in d["contactors"]:
        c = dict(c)
        c["break_repeatable"] = [Rating(**r) for r in c.get("break_repeatable", [])]
        c["break_one_time"] = [Rating(**r) for r in c.get("break_one_time", [])]
        c["overcurrent"] = [tuple(x) for x in c.get("overcurrent", [])]
        cons[c["part"]] = Contactor(**c)
    return fuses, cons
