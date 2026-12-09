"""Busbar model against hand calculations and the Schneider Melsom & Booth example."""
import math
from fuseagent.busbar import Bar, adiabatic_k, k1, mb_current, resistance, steady_temp, transient
from fuseagent.profile import stats, from_time_series


def test_resistance_and_k():
    b = Bar(width_mm=40, thick_mm=5, length_mm=1000)                        # 200 mm2, 1 m
    assert abs(resistance(b, 20) - 1.83e-8 / 200e-6) < 1e-12
    assert abs(adiabatic_k("Cu", 20, 250) - 226 * math.sqrt(math.log(484.5 / 254.5))) < 1e-9


def test_melsom_booth_schneider_example():
    """Schneider MV guide: 2 bars 100 x 10 mm Cu, e/a 0.1, ducted (k4 0.8), 40 -> 90 C: about 2689 A."""
    b = Bar(width_mm=100, thick_mm=10, n=2, k4=0.8)
    assert abs(k1(b) - 1.80) < 1e-9
    assert abs(mb_current(b, 90, 40) - 2689) < 5
    assert k1(Bar(width_mm=10, thick_mm=5, n=2)) is None                    # e/a 0.5: off the table


def test_steady_matches_melsom_booth():
    for b in (Bar(width_mm=40, thick_mm=5), Bar(width_mm=100, thick_mm=10, n=2), Bar(width_mm=30, thick_mm=4, n=3, stacked=True)):
        I = mb_current(b, 105, 65)
        assert abs(steady_temp(b, I, 65) - 105) < 0.01


def test_transient_flat_equals_steady():
    b = Bar(width_mm=40, thick_mm=5)
    _, _, pk, _ = transient(b, [(60, 300)], 40)
    assert abs(pk - steady_temp(b, 300, 40)) < 0.2


def test_window_rms_and_series():
    s = stats([(10, 800), (290, 300)], window=600)
    assert abs(s.rms - math.sqrt((800**2 * 10 + 300**2 * 290) / 300)) < 1e-9
    assert abs(s.rms_window - s.rms) < 1e-9                                 # window = 2 periods
    assert from_time_series([(0, 10), (5, 20), (8, 0)]) == [(5, 10), (3, 20)]
