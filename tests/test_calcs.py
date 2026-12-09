"""Hand calculations for the reference pack, checked against the library."""
import pytest

from fuseagent.calcs import (adiabatic_limit, band_min_time, derate_factor, fault_current, melt_time,
                             time_constant)


def test_fault_current():
    # 900 V / (60 + 10) mOhm = 12,857 A
    assert fault_current(900, 0.060, 0.010) == pytest.approx(12857.14, rel=1e-4)


def test_time_constant():
    # 20 uH / 70 mOhm = 0.2857 ms
    assert time_constant(20e-6, 0.060, 0.010) == pytest.approx(2.857e-4, rel=1e-3)


def test_adiabatic_limit():
    # (143 x 95)^2 = 13,585^2 = 1.8455e8 A^2 s
    assert adiabatic_limit(143, 95) == pytest.approx(1.8455e8, rel=1e-4)


def test_derate_interpolation():
    table = {"25": 1.0, "65": 0.85}
    assert derate_factor(table, 45) == pytest.approx(0.925)
    assert derate_factor(table, -40) == 1.0      # clamped
    assert derate_factor(table, 100) == 0.85     # clamped
    assert derate_factor({}, 65) == 1.0


def test_melt_time_loglog():
    curve = [[1000, 100], [10000, 0.01]]
    # one decade of current spans four decades of time, so sqrt(10) x current -> 1 s
    assert melt_time(curve, 1000 * 10 ** 0.5) == pytest.approx(1.0, rel=1e-6)
    assert melt_time(curve, 500) is None and melt_time(curve, 20000) is None


def test_band_min_time():
    band = [[550, 14400, None], [1000, 5, 100], [1500, 0.5, 15], [2500, None, 1]]
    assert band_min_time(band, 1000) == pytest.approx(5)
    assert band_min_time(band, 3000) is None
