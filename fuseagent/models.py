"""Data models. All units are SI unless the field name says otherwise."""
from __future__ import annotations
from dataclasses import dataclass, field
from enum import Enum
from typing import Optional


class Status(str, Enum):
    PASS = "PASS"
    FAIL = "FAIL"
    UNVERIFIED = "UNVERIFIED"  # the data needed to decide is missing
    SKIPPED = "SKIPPED"        # check skipped by choice; not counted in the verdict


@dataclass
class PackSpec:
    v_min: float              # V, lowest pack voltage
    v_nom: float              # V
    v_max: float              # V, highest pack voltage
    i_cont: float             # A, highest continuous (RMS) current: the design value
    r_pack: float             # ohm, pack internal resistance
    r_ext: float              # ohm, external loop resistance
    l_loop: float             # H, loop inductance
    i_peak: float             # A, peak current
    t_peak: float             # s, duration of the peak
    t_amb_min: float          # degC
    t_amb_max: float          # degC
    cable_area_mm2: float     # mm^2
    cable_k: float            # adiabatic k factor (143 = copper, XLPE)
    name: str = "pack"


@dataclass
class Criteria:
    breaking_margin: float = 1.2          # fuse breaking capacity / prospective fault current
    cable_i2t_margin: float = 2.0         # cable k^2 S^2 / fuse let-through I^2t
    # Eaton fuse installation (application guide BR132015EN Part 1-3, EV catalogue App. 1)
    fuse_conductor_mm2: float | None = None   # conductor at the fuse terminals; None = recommended size
    enclosure_factor: float = 1.0         # extra Ke for a fuse in a closed box (Eaton EV guide)
    air_speed: float = 0.0                # m/s forced air over the fuse -> Kv
    altitude_m: float = 0.0               # -> Ka
    kb: float = 1.0                       # fuse load constant (data sheet; fibre body 0.8)
    cyclic_g: float = 1.6                 # Part 3 cyclic load factor G (1.5-2)
    overload_freq: str = "daily"          # Part 2: "monthly", "weekly", "daily"
    profile_window_s: float = 600.0       # RMS window: Eaton uses any 10 min period
    contactor_margin: float = 1.0         # contactor rating >= margin x current (SAE 2026-26-0165 suggests 1.2-1.25)
    aux_fuse: bool = False                # user answered "yes, add an aux fuse"
    aux_i2t_clearing: float | None = None # A^2 s, aux (branch) fuse total clearing I2t at V max
    aux_i2t_margin: float = 1.0           # main pre-arc I2t must be >= margin x aux clearing I2t
    contactor_break_basis: str = "one_time"  # or "repeatable"
    # contactor weld check when no I2t withstand is published:
    # "derive" = use its shortest short-time rating (I^2 x t, t <= 0.1 s), else skip;
    # "skip" = skip; "unverified" = report UNVERIFIED
    weld_when_missing: str = "derive"


@dataclass
class Rating:
    """A current rating that applies at or below a voltage."""
    voltage: float
    current: float
    note: str = ""


@dataclass
class Fuse:
    part: str
    maker: str
    i_rated: float                          # A, at the maker's reference ambient
    v_rated: float                          # V DC
    breaking_capacity: float                # A, at v_rated
    tau_tested: Optional[float] = None      # s, L/R the breaking capacity applies to
    i_min_break: Optional[float] = None     # A, minimum breaking current
    i2t_clearing: Optional[float] = None    # A^2 s, total clearing I^2t
    i2t_prearc: Optional[float] = None      # A^2 s
    derate: dict = field(default_factory=dict)  # {ambient degC: factor}; empty = not published
    curve: list = field(default_factory=list)   # [[A, s]] melting time vs prospective current
    curve_kind: str = "melting"             # "melting" or "band"
    band: list = field(default_factory=list)    # [[A, min s or None, max s or None]]
    source: str = ""
    source_short: str = ""
    datasheet_url: str = ""
    placeholder: bool = False
    graph: Optional[dict] = None   # datasheet graph image for the web overlay: {src, i: [A min, A max], t: [s min, s max], label}


@dataclass
class Contactor:
    part: str
    maker: str
    i_cont: float                  # A
    v_max: float                   # V DC, max operational voltage
    break_repeatable: list = field(default_factory=list)  # [Rating]
    break_one_time: list = field(default_factory=list)    # [Rating]
    overcurrent: list = field(default_factory=list)       # [(A, s)] it can carry
    i2t_withstand: Optional[float] = None                 # A^2 s, short-time withstand
    i_cont_conductors: list = field(default_factory=list) # [(mm2, A)] continuous carry by terminal conductor size
    source: str = ""
    source_short: str = ""
    datasheet_url: str = ""
    graph: Optional[dict] = None   # datasheet graph image for the web overlay: {src, i: [A min, A max], t: [s min, s max], label}


@dataclass
class CheckResult:
    name: str
    status: Status
    value: Optional[float]
    limit: Optional[float]
    detail: str
    sources: list = field(default_factory=list)
