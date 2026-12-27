#!/usr/bin/env python3
"""Generate multi-layer frontend/TS (Node V8) and Python (stdlib trace) coverage summaries."""
from __future__ import annotations

import glob
import json
from pathlib import Path
import re
import shutil
import subprocess
import sys
import trace
import unittest

ROOT = Path(__file__).resolve().parents[1]
OUT_DIR = ROOT / "test-results"
TRIPLE_DQ = '"' * 3
TRIPLE_SQ = "'" * 3


def run_python_trace_coverage() -> dict:
    py_root = (ROOT / "py_modules" / "keyboard_buddy").resolve()
    sys.path.insert(0, str(ROOT / "py_modules"))
    sys.path.insert(0, str(ROOT))

    tracer = trace.Trace(count=1, trace=0)

    def _run_suite() -> unittest.TestResult:
        loader = unittest.TestLoader()
        suite = loader.discover(str(ROOT / "tests"), pattern="test_*.py")
        runner = unittest.TextTestRunner(verbosity=1)
        return runner.run(suite)

    result = tracer.runfunc(_run_suite)
    if not result.wasSuccessful():
        raise SystemExit("Python unit tests failed during coverage run")

    counts = tracer.results().counts
    files_report = []
    total_exec = 0
    total_hit = 0
    for py_file in sorted(py_root.glob("*.py")):
        lines = py_file.read_text(encoding="utf-8").splitlines()
        executable = 0
        hit = 0
        for lineno, raw in enumerate(lines, 1):
            s = raw.strip()
            if not s or s.startswith("#") or s in {TRIPLE_DQ, TRIPLE_SQ} or s.startswith((TRIPLE_DQ, TRIPLE_SQ)):
                continue
            executable += 1
            if counts.get((str(py_file), lineno), 0) > 0:
                hit += 1
        total_exec += executable
        total_hit += hit
        pct = round((hit * 100.0 / executable), 1) if executable else 100.0
        files_report.append({"file": py_file.name, "hitLines": hit, "candidateLines": executable, "linePct": pct})

    return {
        "hitLines": total_hit,
        "candidateLines": total_exec,
        "linePct": round((total_hit * 100.0 / total_exec), 1) if total_exec else 100.0,
        "files": files_report,
    }


def run_node_test_coverage() -> dict:
    node_bin = shutil.which("node") or str(Path.home() / ".local/bin/node")
    test_files = sorted(glob.glob(str(ROOT / "tests" / "*.test.mjs")))
    cmd = [node_bin, "--experimental-strip-types", "--experimental-test-coverage", "--test", *test_files]
    proc = subprocess.run(cmd, cwd=str(ROOT), capture_output=True, text=True)
    if proc.returncode != 0:
        sys.stderr.write(proc.stdout + "\n" + proc.stderr)
        raise SystemExit(f"Node coverage run failed with {proc.returncode}")
    m = re.search(r"all files\s*\|\s*([0-9.]+)\s*\|\s*([0-9.]+)\s*\|\s*([0-9.]+)", proc.stdout)
    if m:
        return {
            "linePct": float(m.group(1)),
            "branchPct": float(m.group(2)),
            "funcsPct": float(m.group(3)),
        }
    return {"rawPassed": True}


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    node_cov = run_node_test_coverage()
    py_cov = run_python_trace_coverage()
    summary = {
        "frontendNodeV8": node_cov,
        "pythonHostTrace": {
            "hitLines": py_cov["hitLines"],
            "candidateLines": py_cov["candidateLines"],
            "linePct": py_cov["linePct"],
        },
    }
    out_file = OUT_DIR / "coverage-summary.json"
    out_file.write_text(json.dumps({"summary": summary, "pythonFiles": py_cov["files"]}, indent=2) + "\n", encoding="utf-8")
    print("Coverage summary written to", out_file)
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
