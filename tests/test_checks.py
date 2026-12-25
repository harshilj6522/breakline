"""Check logic on synthetic parts with known answers."""
from fuseagent.checks import (check_breaking_capacity, check_cable, check_coordination,
                              check_peak, check_weld)
from fuseagent.library import load_components, load_pack
from fuseagent.models import Contactor, Criteria, Fuse, PackSpec, Rating, Status

PACK = PackSpec(v_min=600, v_nom=800, v_max=900, i_cont=250,
                r_pack=0.06, r_ext=0.01, l_loop=20e-6, i_peak=600, t_peak=10,
                t_amb_min=-40, t_amb_max=65, cable_area_mm2=95, cable_k=143)
CRIT = Criteria(contactor_break_basis="repeatable")  # fixtures carry repeatable ratings only


def fuse(**kw):
    base = dict(part="F", maker="test", i_rated=400, v_rated=1000, breaking_capacity=20000,
                tau_tested=1e-3, i_min_break=1200, i2t_clearing=6e5)
    base.update(kw)
    return Fuse(**base)


def con(**kw):
    base = dict(part="K", maker="test", i_cont=300, v_max=1000,
                break_repeatable=[Rating(1000, 1500)], overcurrent=[(600, 165)])
    base.update(kw)
    return Contactor(**base)


def test_breaking_capacity_margin():
    # need 12,857 x 1.2 = 15,429 A
    assert check_breaking_capacity(PACK, fuse(breaking_capacity=16000), CRIT)[0].status == Status.PASS
    assert check_breaking_capacity(PACK, fuse(breaking_capacity=15000), CRIT)[0].status == Status.FAIL


def test_tau_tested():
    assert check_breaking_capacity(PACK, fuse(tau_tested=0.2e-3), CRIT)[1].status == Status.FAIL


def test_coordination_pass_and_gap():
    assert check_coordination(PACK, fuse(i_min_break=1200), con(), CRIT).status == Status.PASS
    assert check_coordination(PACK, fuse(i_min_break=2000), con(), CRIT).status == Status.FAIL


def test_coordination_never_extrapolates_voltage():
    k = con(break_repeatable=[Rating(800, 5000)])  # strong rating, but below 900 V
    assert check_coordination(PACK, fuse(), k, CRIT).status == Status.UNVERIFIED


def test_weld_uses_published_withstand_only():
    k = con(overcurrent=[(300, 1e9), (8000, 0.005)])            # short-time ratings are not turned into I2t
    assert check_weld(fuse(i2t_clearing=3e5), k, Criteria()).status == Status.SKIPPED
    assert check_weld(fuse(), con(i2t_withstand=1e6), Criteria()).status == Status.PASS
    assert check_weld(fuse(i2t_clearing=2e6), con(i2t_withstand=1e6), Criteria()).status == Status.FAIL


def test_cable():
    assert check_cable(PACK, fuse(i2t_clearing=6e5), CRIT).status == Status.PASS
    assert check_cable(PACK, fuse(i2t_clearing=1e8), CRIT).status == Status.FAIL


def test_peak():
    assert check_peak(PACK, con(overcurrent=[(600, 165)])).status == Status.PASS
    assert check_peak(PACK, con(overcurrent=[(600, 5)])).status == Status.FAIL


def test_library_loads():
    pack, crit = load_pack()
    fuses, cons = load_components()
    assert pack.v_max == 405 and pack.i_cont == 400
    assert "GER-400ST" in cons and "HVC500B" in cons
    assert {"EVR40-550", "EVKR60-600", "EVFP-38-500 (2979)"} <= set(fuses)


def test_screening():
    from fuseagent.checks import screen_contactor
    pack, _ = load_pack()
    _, cons = load_components()
    kept = {p for p, c in cons.items() if not screen_contactor(pack, c)}
    assert kept == {"GER-400ST", "GER-M400ST", "GER-M400ST G2", "HVC500B", "HVC500B-E (dual coil)",
                    "EVC 500", "STEV400A", "HX460", "HFE82V-400M", "EV200 (Kilovac)"}       # 400 A parts meet 400 A RMS
    # with a 410 A RMS the full check fails a 400 A part
    from fuseagent.checks import check_continuous
    fuses, _ = load_components()
    from dataclasses import replace
    assert check_continuous(replace(pack, i_cont=410), fuses["EVR40-550"], cons["GER-400ST"])[1].status == Status.FAIL


def test_peak_unverified_without_overcurrent_data():
    assert check_peak(PACK, con(overcurrent=[])).status == Status.UNVERIFIED


def test_missing_fuse_data_is_unverified():
    f = fuse(i_min_break=None, i2t_clearing=None, tau_tested=None)
    assert check_coordination(PACK, f, con(), CRIT).status == Status.UNVERIFIED
    assert check_cable(PACK, f, CRIT).status == Status.UNVERIFIED
    assert check_breaking_capacity(PACK, f, CRIT)[1].status == Status.UNVERIFIED


def test_fuse_overload_eaton_example_2():
    """Guide Example 2: 200 A fuse, 300 A for 5 s several times a day, It(5 s) = 600 A -> limit 360 A."""
    from fuseagent.checks import check_fuse_overload
    curve = [[400, 100], [600, 5], [1500, 0.1]]
    p = PackSpec(**{**PACK.__dict__, "i_peak": 300, "t_peak": 5})
    r = check_fuse_overload(p, fuse(i_rated=200, curve=curve), CRIT)
    assert r.status == Status.PASS and abs(r.limit - 360) < 1e-6
    p = PackSpec(**{**PACK.__dict__, "i_peak": 380, "t_peak": 5})
    assert check_fuse_overload(p, fuse(i_rated=200, curve=curve), CRIT).status == Status.FAIL
    p = PackSpec(**{**PACK.__dict__, "i_peak": 300, "t_peak": 500})          # outside curve time range
    assert check_fuse_overload(p, fuse(i_rated=200, curve=curve), CRIT).status == Status.UNVERIFIED


def test_ib_k_factors():
    from fuseagent.checks import fuse_ib
    f = fuse(i_rated=200, derate={"20": 1.0, "40": 0.9})
    ib, k, _ = fuse_ib(f, 40, Criteria(enclosure_factor=1.0))
    assert abs(ib - 180) < 1e-9                                               # Kt only
    ib, k, _ = fuse_ib(f, 40, Criteria(enclosure_factor=0.8))
    assert abs(ib - 200 * 0.9 * 0.8) < 1e-9
    assert fuse_ib(fuse(), 40, CRIT)[0] is None                              # no Kt table


def test_profile_eaton_example_3():
    """Guide Example 3: 150 A 2 min + 100 A 15 min, RMS ~107 A, G check 171 A < 200 A passes;
    It(2 min) = 440 A, B(17 min) = 0.32 -> 141 A < 150 A pulse fails."""
    from fuseagent.checks import check_profile
    from fuseagent.profile import stats
    prof = stats([(120, 150), (900, 100)])
    assert abs(prof.rms - 107.1) < 0.1
    f = fuse(i_rated=200, derate={"20": 1.0, "100": 1.0}, curve=[[300, 3600], [440, 120], [2000, 0.1]])
    r = check_profile(f, con(), Criteria(enclosure_factor=1.0), prof, 20)
    assert [x.status for x in r] == [Status.PASS, Status.PASS, Status.FAIL, Status.PASS]
    assert abs(r[2].limit - 0.316 * 440) < 1
    assert all(x.status == Status.SKIPPED for x in check_profile(f, con(), CRIT, None, 20))



def test_aux_fuse():
    from fuseagent.checks import check_aux, run_all
    f = fuse(i_rated=550)
    b, r = check_aux(PACK, f, Criteria(aux_i_rated=50, aux_breaking_capacity=1e6))
    assert b.status == Status.PASS and r.status == Status.PASS                # 11x, huge breaking
    b, r = check_aux(PACK, f, Criteria(aux_i_rated=400, aux_breaking_capacity=1.0))
    assert b.status == Status.FAIL and r.status == Status.FAIL                # 1.4x, 1 A breaking
    assert [x.status for x in check_aux(PACK, f, Criteria())] == [Status.SKIPPED, Status.SKIPPED]
    names = lambda crit: [x.name for x in run_all(PACK, f, con(), crit)]
    assert "Aux fuse rating ratio" not in names(CRIT)                        # "no aux fuse": no rows at all
    assert "Aux fuse rating ratio" in names(Criteria(aux_fuse=True, contactor_break_basis="repeatable"))


def test_contactor_margin():
    from fuseagent.checks import check_continuous
    p = PackSpec(**{**PACK.__dict__, "i_cont": 410})
    c = con(i_cont=500)
    assert check_continuous(p, fuse(), c, Criteria())[1].status == Status.PASS             # 500 >= 410
    assert check_continuous(p, fuse(), c, Criteria(contactor_margin=1.25))[1].status == Status.FAIL   # 500 < 512.5


def test_contactor_peak_interpolates_and_no_data_is_unverified():
    from fuseagent.checks import check_peak
    p = PackSpec(**{**PACK.__dict__, "i_peak": 800, "t_peak": 10})
    assert check_peak(p, con(overcurrent=[(400, 1e9), (500, 900), (750, 120)])).status == Status.UNVERIFIED   # beyond data
    assert check_peak(p, con(overcurrent=[(400, 1e9), (8000, 0.05)])).status == Status.UNVERIFIED              # one point
    r = check_peak(p, con(overcurrent=[(500, 2000), (1350, 15)]))                                               # between points
    assert r.status == Status.PASS and r.value > 10
    assert check_peak(p, con(overcurrent=[(600, 20), (1000, 2)])).status == Status.FAIL                         # curve too short


def test_profile_turns_i_max_checks_into_info():
    from fuseagent.checks import run_all
    from fuseagent.profile import stats
    names = [r.name for r in run_all(PACK, fuse(), con(), CRIT, stats([(60, 100)]))]
    assert "Fuse continuous (Ib, K factors) (info)" in names and "Contactor continuous (info)" in names
    assert "Contactor continuous" in [r.name for r in run_all(PACK, fuse(), con(), CRIT)]


def test_contactor_pulses_from_profile():
    from fuseagent.checks import check_contactor_pulses, run_all
    from fuseagent.profile import stats
    c = con(i_cont=400, overcurrent=[(400, 1e9), (600, 900), (900, 120)])
    assert check_contactor_pulses(c, stats([(60, 700), (600, 200)])).status == Status.PASS      # 700 A 60 s inside curve
    assert check_contactor_pulses(c, stats([(300, 900), (600, 200)])).status == Status.FAIL     # 900 A for 300 s > 120 s
    assert check_contactor_pulses(c, stats([(10, 1500), (600, 200)])).status == Status.UNVERIFIED  # above the data
    names = [r.name for r in run_all(PACK, fuse(), c, CRIT, stats([(60, 700), (600, 200)]))]
    assert "Contactor peak overcurrent (info)" in names and "Fuse overload (info)" in names
    assert "Contactor pulses (profile)" in names


def test_peak_within_continuous_passes():
    from fuseagent.checks import check_peak
    p = PackSpec(**{**PACK.__dict__, "i_peak": 450, "t_peak": 10})
    assert check_peak(p, con(i_cont=500)).status == Status.PASS


def test_peak_uses_biggest_conductor_rating_and_names_min_conductor():
    """HX460: 400 A with 203 mm2, 1000 A with 633 mm2 (datasheet). 700 A passes and names 633 mm2."""
    from fuseagent.checks import _carry
    from fuseagent.models import Contactor
    con = Contactor(part="HX460", maker="Sensata", i_cont=400, v_max=1500,
                    overcurrent=[(400, 1e9), (8000, 0.05), (10000, 0.002)],
                    i_cont_conductors=[(203, 400), (304, 600), (633, 1000)])
    r = _carry("Contactor peak overcurrent", con, 700, 10)
    assert r.status.name == "PASS" and r.value == 1000
    assert "min conductor 633 mm2" in r.detail
    assert "min conductor 203 mm2" in _carry("x", con, 300, 10).detail
    assert _carry("x", con, 1200, 10).status.name == "UNVERIFIED"   # above every continuous row: no guess



def test_cyclic_g_from_profile():
    from fuseagent.profile import stats, cyclic_g
    steady = stats([(600, 200)])
    assert abs(steady.i_hi - 200) < 1e-6 and abs(steady.i_lo - 200) < 1e-6
    assert cyclic_g(steady, 400) == (0.0, 1.25)                              # steady load: G 1.25
    swing = stats([(300, 400), (300, 0)])                                    # cold to fully loaded
    assert abs(cyclic_g(swing, 400)[1] - 1.6) < 1e-9
    s, G = cyclic_g(swing, 800)                                              # bigger fuse cycles less
    assert abs(s - 0.25) < 1e-6 and abs(G - (1.25 + 0.35 * 0.25)) < 1e-6


def test_coordination_only_selected_basis():
    from fuseagent.checks import run_all
    names = lambda basis: [r.name for r in run_all(PACK, fuse(), con(), Criteria(contactor_break_basis=basis))]
    assert [n for n in names("one_time") if n.startswith("Coordination gap")] == ["Coordination gap (one_time break)"]
    assert [n for n in names("repeatable") if n.startswith("Coordination gap")] == ["Coordination gap (repeatable break)"]
