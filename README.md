# Fuse & Contactor Check Agent

Deterministic checks for an HV pack's fuse and contactor. No AI in this layer: every number
comes from code you can test, and every result cites the datasheet it used.

## Setup on a Mac

1. Open **Terminal** and check for Python 3.10 or newer:
   ```
   python3 --version
   ```
   If it's missing or older, install the macOS installer from https://www.python.org/downloads/
   (or `brew install python` if you use Homebrew), then open a new Terminal window.

2. Move this folder to `~/Documents/fuse-agent`, then:
   ```
   cd ~/Documents/fuse-agent
   python3 -m venv .venv
   source .venv/bin/activate
   pip install -r requirements.txt
   ```

3. Run the tests and the checks:
   ```
   python -m pytest -q
   python run_check.py
   python run_check.py --one-time
   open plots
   ```
   Each fuse/contactor pair gets a log-log chart in `plots/`: fuse melting curve, contactor
   carry limit and breaking limits, the coordination gap, cable k²S² limit, the continuous
   band, the peak point and the prospective fault current.

Run `source .venv/bin/activate` again each time you open a new Terminal.

## Layout

| Path | What it does |
|---|---|
| `fuseagent/calcs.py` | Pure maths: fault current, L/R, adiabatic k²S², derating |
| `fuseagent/checks.py` | Pass/fail checks. Missing data gives UNVERIFIED, never a guess |
| `fuseagent/models.py` | Data classes for the pack, criteria and components |
| `fuseagent/library.py` | Loads the JSON files |
| `fuseagent/plot.py` | The combined fuse/contactor curve chart |
| `data/reference_design.json` | Illustrative 900 V pack and pass criteria |
| `data/components.json` | Component library, each entry with its datasheet source |
| `tests/` | Hand-calculation and logic tests |

## Checks

| Check | Rule |
|---|---|
| Voltage ratings | Fuse and contactor rated ≥ pack max voltage |
| Fuse breaking capacity | ≥ prospective fault current × margin (1.2) |
| Fuse tested time constant | Fuse test L/R ≥ circuit L/R |
| Coordination gap | Contactor breaks at least the fuse's minimum breaking current, at a voltage ≥ pack max |
| Contactor weld | Fuse let-through I²t ≤ contactor short-time withstand |
| Cable withstand | k²S² ≥ fuse let-through I²t × margin (2) |
| Continuous | Fuse (derated at max ambient) and contactor ≥ continuous current |
| Peak (contactor) | A contactor overcurrent rating covers the peak current for its duration |
| Peak (fuse) | Fuse melting time at the peak ≥ 3 × the peak duration |

## Status of the data

- Contactors: LS e-Mobility catalog 230822 (pp.6-9) and TDK HVC product brief 2020.
- Eaton fuses: EV fuse catalog EMOB0062. Ratings and I²t from the tables; melting curves
  digitized from the catalog charts by pixel colour (about ±5% in current); Kt from p.84.
- PEC fuses: pecj.co.jp pages and product PDFs. PEC publishes only a 4-point time band, no
  minimum breaking current, L/R, I²t or derating. Breaking capacity uses the PDF's 16 kA
  (the web page says 30 kA).
- Missing data gives UNVERIFIED, never a guess.
