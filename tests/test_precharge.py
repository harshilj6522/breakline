"""Hand calculations for precharge sizing: 405 V, 1000 uF, 95 % in 300 ms."""
import math

import pytest

from fuseagent.models import Status
from fuseagent.precharge import check_precharge, nearest_e12, size_precharge


def test_size_for_target_time():
    r = size_precharge(405, 1000, 95, t_target_ms=300)
    # R = 0.3 / (1e-3 x ln 20) = 100.14 ohm
    assert r.r_ohm == pytest.approx(0.3 / (1e-3 * math.log(20)), rel=1e-9)
    assert r.r_ohm == pytest.approx(100.14, rel=1e-3)
    assert r.t_pre == pytest.approx(0.300, rel=1e-9)
    assert r.tau == pytest.approx(0.10014, rel=1e-3)
    assert r.t_99 == pytest.approx(0.10014 * math.log(100), rel=1e-3)   # ~461 ms
    assert r.i_peak == pytest.approx(405 / 100.14, rel=1e-3)            # ~4.04 A
    assert r.p_peak == pytest.approx(405 ** 2 / 100.14, rel=1e-3)       # ~1638 W
    # E = 0.5 x 1e-3 x 405^2 x (1 - 0.05^2) = 81.81 J
    assert r.energy == pytest.approx(0.5 * 1e-3 * 405 ** 2 * (1 - 0.05 ** 2), rel=1e-9)
    assert r.dv_close == pytest.approx(20.25)


def test_check_given_resistor_and_attempts():
    r = size_precharge(405, 1000, 95, r_ohm=82, attempts=3)
    assert r.t_pre == pytest.approx(82e-3 * math.log(20), rel=1e-9)     # ~246 ms
    assert r.energy_total == pytest.approx(3 * r.energy)


def test_checks_and_skips():
    r = size_precharge(405, 1000, 95, t_target_ms=300)
    res = check_precharge(r, t_max_ms=250, r_energy_J=100, relay_current_A=None)
    assert [x.status for x in res] == [Status.FAIL, Status.PASS, Status.SKIPPED]


def test_nearest_e12():
    assert nearest_e12(100.14) == pytest.approx(100)
    assert nearest_e12(75) == pytest.approx(82)   # 75 sits nearer 82 than 68 on a log scale
    assert nearest_e12(4.3) == pytest.approx(3.9) or nearest_e12(4.3) == pytest.approx(4.7)
