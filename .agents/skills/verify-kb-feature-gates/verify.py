#!/usr/bin/env python3
"""Verify Keyboard Buddy UI & backend feature-dependency gates via TLC 1.7.4 + live source probes."""
from __future__ import annotations

import argparse
import concurrent.futures
import hashlib
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parent
REPO_ROOT = ROOT.parents[2]
TLC_SHA256 = "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88"
TLC_URL = "https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar"


def resolve_tla2tools() -> Path:
    candidates = []
    if os.environ.get("TLA2TOOLS"):
        candidates.append(Path(os.environ["TLA2TOOLS"]))
    candidates.extend([
        Path.home() / ".cache" / "tlaplus" / "tla2tools-1.7.4.jar",
        Path.home() / ".cache" / "tlaplus" / "tla2tools.jar",
        Path.home() / ".cache" / "poteto-mode-openbot" / "toolchain" / "tla2tools.jar",
    ])
    for cand in candidates:
        p = cand.expanduser().resolve()
        if p.is_file() and hashlib.sha256(p.read_bytes()).hexdigest() == TLC_SHA256:
            return p
    raise SystemExit(f"Expected TLC 1.7.4 jar (SHA256 {TLC_SHA256}); set TLA2TOOLS or download {TLC_URL}")


def resolve_java() -> str:
    if os.environ.get("JAVA"):
        found = shutil.which(os.environ["JAVA"]) or os.environ["JAVA"]
        if Path(found).is_file():
            return str(found)
    found = shutil.which("java")
    if found:
        return found
    java_home = os.environ.get("JAVA_HOME", "").strip()
    if java_home:
        fallback = Path(java_home) / "bin" / "java"
        if fallback.is_file():
            return str(fallback)
    raise SystemExit("Set JAVA to a Java 11+ executable or put java on PATH")


def resolve_node() -> str:
    if os.environ.get("NODE"):
        return os.environ["NODE"]
    found = shutil.which("node")
    if found:
        return found
    mise_dir = Path.home() / ".local" / "share" / "mise" / "installs" / "node"
    if mise_dir.is_dir():
        bins = sorted(mise_dir.glob("*/bin/node"))
        if bins:
            return str(bins[-1])
    raise SystemExit("node >= 22.6 is required for --source checks")


def run_tlc_checks(out: Path, include_mutations: bool) -> bool:
    jar = resolve_tla2tools()
    java = resolve_java()
    cfg = ROOT / "FeatureDependencyGates.cfg"
    spec = ROOT / "FeatureDependencyGates.tla"
    module = cfg.stem
    baseline = cfg.read_text(encoding="utf-8")
    jobs: list[tuple[str, str | None]] = [("baseline", None)]
    if include_mutations:
        for raw in (ROOT / "mutations.tsv").read_text(encoding="utf-8").splitlines():
            line = raw.strip()
            if line and not line.startswith("#"):
                name, inv = line.split()
                jobs.append((name, inv))

    def check(job: tuple[str, str | None]) -> bool:
        name, expected = job
        text = baseline
        if expected:
            text = re.sub(r"^CONSTANT Mutation = .*$", f"CONSTANT Mutation = \"{name}\"", baseline, flags=re.M)
            text = re.sub(r"^INVARIANT .*$\n?", "", text, flags=re.M) + f"INVARIANT {expected}\n"
        with tempfile.TemporaryDirectory(prefix=f"tlc-{module}-") as scratch:
            sdir = Path(scratch)
            shutil.copy2(spec, sdir / spec.name)
            (sdir / cfg.name).write_text(text, encoding="utf-8")
            cmd = [
                java,
                "-XX:+UseParallelGC",
                "-Xmx512m",
                "-cp",
                str(jar),
                "tlc2.TLC",
                "-workers",
                "1",
                "-fp",
                "0",
                "-config",
                cfg.name,
                spec.name,
            ]
            res = subprocess.run(
                cmd,
                cwd=sdir,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                encoding="utf-8",
                timeout=120,
                check=False,
            )
        log = out / f"tlc-{name}.log"
        log.write_text(res.stdout, encoding="utf-8")
        viol = re.search(r"Error: Invariant (\w+) is violated(?:\.| by the initial state:)", res.stdout)
        actual = viol.group(1) if viol else None
        passed = (
            (res.returncode == 12 and actual == expected)
            if expected
            else (res.returncode == 0 and "No error has been found" in res.stdout)
        )
        cnts = re.findall(r"([\d,]+) distinct states found", res.stdout)
        detail = f"{cnts[-1]} states" if cnts else f"exit {res.returncode}"
        suffix = f"; {actual} violated" if actual else ""
        print(f"{module}/{name}: {"PASS" if passed else "FAIL"} — {detail}{suffix} ({log})", flush=True)
        return passed

    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        results = list(pool.map(check, jobs))
    return all(results)


def run_source_suite(repo: Path, out: Path, label_prefix: str = "source") -> tuple[bool, str]:
    node = resolve_node()
    cmds = [
        ("js-gates", [node, "--experimental-strip-types", "--test", "tests/feature_gate_alignment.test.mjs"]),
        ("py-gates", ["python3", "-m", "unittest", "tests/test_feature_gates.py"]),
    ]
    combined_out = []
    for tag, cmd in cmds:
        res = subprocess.run(
            cmd,
            cwd=repo,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            encoding="utf-8",
            timeout=120,
            check=False,
        )
        log = out / f"{label_prefix}-{tag}.log"
        log.write_text(res.stdout, encoding="utf-8")
        combined_out.append(res.stdout)
        if res.returncode != 0:
            return False, "\n".join(combined_out)
    return True, "\n".join(combined_out)


def copy_isolated_repo(src: Path, dst: Path) -> None:
    dst.mkdir(parents=True, exist_ok=True)
    for entry in ("src", "py_modules", "tests", "config", "backend-rs", "bin", "ibus", "licenses", "package.json", "tsconfig.json", "node_modules"):
        sp = src / entry
        dp = dst / entry
        if entry in ("node_modules", "bin") and sp.is_dir():
            dp.symlink_to(sp.resolve(), target_is_directory=True)
        elif entry == "backend-rs" and sp.is_dir():
            shutil.copytree(sp, dp, ignore=shutil.ignore_patterns("target", "__pycache__", "._*"))
        elif sp.is_dir():
            shutil.copytree(sp, dp, ignore=shutil.ignore_patterns("__pycache__", "._*"))
        elif sp.is_file():
            shutil.copy2(sp, dp)


def run_prove_break(repo: Path, out: Path) -> bool:
    breaks = [
        (
            "break-voice-phantom",
            "src/oskState.ts",
            "return Boolean(isVoiceEngineReady(state) && (state?.voice?.enabled ?? true));",
            "return Boolean(state?.voice?.enabled ?? true);",
        ),
        (
            "break-postinit-lock",
            "src/oskState.ts",
            "export function canConfigureLexiconAssets(state?: PluginState | null): boolean {\n  return isCoreEngineReady(state);",
            "export function canConfigureLexiconAssets(state?: PluginState | null): boolean {\n  return isCoreLexiconActive(state);",
        ),
        (
            "break-rpc-preinit-addon",
            "py_modules/keyboard_buddy/feature_gates.py",
            "return bool(state.get(\"activeRepoId\")) and paths.librime_so.is_file()",
            "return True",
        ),
        (
            "break-torn-mid-deploy",
            "py_modules/keyboard_buddy/plugin.py",
            'deployed = (not self._host._uncommitted_core_deploy) and (paths.rime_user_dir / "build" / "default.yaml").is_file()',
            'deployed = (paths.rime_user_dir / "build" / "default.yaml").is_file()',
        ),
        (
            "break-stale-swipe-on-dep-delete",
            "py_modules/keyboard_buddy/rpc_lexicon.py",
            '    if not is_en_swipe_lexicon_active(paths, st) and st.get("swipeEnabled"):\n        updates["swipeEnabled"] = False',
            '    if False and st.get("swipeEnabled"):\n        updates["swipeEnabled"] = False',
        ),
    ]
    for label, rel_path, needle, broken in breaks:
        with tempfile.TemporaryDirectory(prefix=f"kb-break-{label}-") as scratch:
            copy_dir = Path(scratch) / "repo"
            copy_isolated_repo(repo, copy_dir)
            target = copy_dir / rel_path
            orig = target.read_text(encoding="utf-8")
            if orig.count(needle) != 1:
                print(f"prove-break/{label}: FAIL — mutation anchor not unique in {rel_path}", flush=True)
                return False
            target.write_text(orig.replace(needle, broken, 1), encoding="utf-8")
            ok, _ = run_source_suite(copy_dir, out, label_prefix=label)
            if ok:
                print(f"prove-break/{label}: FAIL — broken source unexpectedly passed!", flush=True)
                return False
            print(f"prove-break/{label}: PASS — broken source rejected ({out / (label + "-js-gates.log")})", flush=True)
    return True


def main() -> int:
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--out", type=Path, help="new directory for verification logs")
    cli.add_argument("--mutations", action="store_true", help="verify every TLA+ fault mutation fails its invariant")
    cli.add_argument("--source", action="store_true", help="run live codebase UI/backend gate alignment checks")
    cli.add_argument("--prove-break", action="store_true", help="verify isolated real-code mutations are caught")
    cli.add_argument("--repo", type=Path, default=REPO_ROOT, help="Keyboard Buddy repo root")
    args = cli.parse_args()

    out = args.out.resolve() if args.out else Path(tempfile.mkdtemp(prefix="kb-verify-feature-gates-"))
    if args.out:
        out.mkdir(parents=True, exist_ok=False)

    ok_tlc = run_tlc_checks(out, args.mutations)
    ok_src = True
    if args.source or args.prove_break:
        ok_src, _ = run_source_suite(args.repo.resolve(), out, label_prefix="source")
        print(f"source-alignment: {"PASS" if ok_src else "FAIL"} ({out})", flush=True)
    ok_break = True
    if args.prove_break:
        ok_break = run_prove_break(args.repo.resolve(), out)

    return 0 if (ok_tlc and ok_src and ok_break) else 1


if __name__ == "__main__":
    raise SystemExit(main())
