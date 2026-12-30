"""Run Porta acceptance suites and join their evidence to docs/acceptance.md."""
import argparse
import datetime
import json
import math
import os
from pathlib import Path
import platform
import re
import runpy
import subprocess
import sys
import tempfile
import time
import zipfile

from render import write_report

ROOT = Path(__file__).resolve().parents[2]
CRITERIA = ROOT / "docs/acceptance.md"
PARTITIONS = runpy.run_path(str(ROOT / "tests/partitions/run.py"))
PIN = PARTITIONS["VERSION"]
APPROVED_VERSIONS = frozenset(runpy.run_path(str(ROOT / "tests/extension/run.py"))["REVIEWED_CRXS"].values())
VERIFIED_CRX = re.compile(r"^Verified 1Password CRX (.*)$", re.MULTILINE)

BAR_BATCHES = ("24 title updates", "24 tab switches", "24 session switches", "24 tab moves", "24 tab cycles")

# A zero exit without the expected final postconditions is not a pass.
PROOFS = {
    "home": [f"PASS home {mode} template {outcome}" for mode in ("native", "legacy")
             for outcome in ("shared context blocked", "separate contexts, reload, address and search")],
    "omnibox": ["PASS stock Chrome: edit, Escape, Ctrl+T, switch with Ctrl+1, navigate in the intended tab"],
    "sidebar": ["PASS 1Password setup", "PASS session grouping", "PASS section controls, tab identity and drag",
                "PASS section controls, tab identity and restart", "routing homes first", "routing panel first"],
    "bar": ["PASS local favicon cache", *BAR_BATCHES,
            "PASS resizable sidebar drag", "PASS unread dots scoped to tabs",
            "PASS centered settings", "PASS update instructions and version-only copy",
            "PASS update check, retry, download, schedule and cancel over loopback",
            "PASS section-local +", "PASS child request checks only the active tab",
            "PASS rapid reselection keeps the requested session and tab",
            "PASS close ignores stale replies after reselection and window transfer",
            "PASS session names follow titles, override, reload, move, reset and temporary lifetime scope",
            "PASS recovery after two missed collapse signals at 206px",
            "PASS frame callbacks and 206 -> 60 -> 206 after a missed expansion",
            "PASS startup cover at 2/4 and 3/4, then selected session with background request pending",
            "PASS restart with four tabs, selected tab, persistent name and section",
            "PASS horizontal session tabs"],
    "kit": ["PASS kit: simulated A → B signature, cookie verdict " + state
            for state in ("isolated", "shared", "unknown")],
    "stock": [f"PASS stock {PIN} restart", 'site markers (A,B,default) ["b","b","b"]',
              "PASS stock popup redirect", "PASS saved context-menu", "PASS virtual CTAP2 simulated sync",
              "shared storage observed (stock control)"],
    "worker": [f"PASS stock {PIN} {stage} 3 standard tabs, 1 window, shared control extension 1 official worker"
               for stage in ("fresh", "restart")] + ["PASS virtual CTAP2 simulated sync"],
}
NATIVE = {"frame": "PASS Porta native frame,", "isolated": "PASS isolated core (1Password not loaded)",
          "native-worker": "PASS isolated with 1Password worker (vault authentication not tested)"}
STARTUP = re.compile(r"^Porta startup (cookies-ready|step-layout) ([0-9]{1,6}) ms$", re.MULTILINE)
UI_ID = re.compile(r"^Porta UI ([0-9a-f]{12})$", re.MULTILINE)
OPEN = {"device": ("MANUAL", "実機操作・実アカウントの確認が必要"),
        "release": ("MANUAL", "配布物の適用、再起動とセッション保持は実機確認が必要")}


# Keep the IDs stable. Removing a single row from a multi-case suite must fail CI.
GROUP_KEYS = (
    ("home",) * 5, ("omnibox",) * 3, ("bar",) * 15, ("sidebar",) * 4, ("sidebar",),
    ("stock",) * 3 + ("worker", "kit", "kit"),
    ("frame",) * 2 + ("isolated",) * 4 + ("native-worker",),
    ("device",) * 5, ("release",),
)
CASE_KEYS = {f"AC{group:02}-{i:02}": key for group, keys in enumerate(GROUP_KEYS, 1)
             for i, key in enumerate(keys, 1)}


def scenarios(source):
    cases = []
    for line in source.splitlines():
        if not line.startswith("| AC"):
            continue
        cid, priority, label, action, expect, key = (part.strip() for part in line.strip("|").split("|"))
        if (not re.fullmatch(r"AC\d\d-\d\d", cid) or priority not in ("P0", "P1")
                or not all([label, action, expect]) or cid in {row["id"] for row in cases}):
            raise ValueError(f"Invalid acceptance case {cid}")
        cases.append(dict(id=cid, priority=priority, label=label, action=action, expect=expect, suite=key))
    if ({c["id"]: c["suite"] for c in cases} != CASE_KEYS or
            set(CASE_KEYS.values()) != set(PROOFS) | set(NATIVE) | set(OPEN)):
        raise ValueError("Acceptance table and test suites do not match")
    return cases


def result(status, note, duration=0, **extra):
    return dict(status=status, note=note, seconds=round(duration, 1), **extra)


def execute(cmd, timeout, env):
    start = time.monotonic()
    try:
        proc = subprocess.run(cmd, cwd=ROOT, env=env, timeout=timeout, stdout=subprocess.PIPE,
                              stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace")
        return proc.returncode, proc.stdout, time.monotonic() - start
    except subprocess.TimeoutExpired:
        return 124, "timeout", time.monotonic() - start


def verdict(key, code, output, elapsed):
    missing = [part for part in PROOFS[key] if part not in output]
    if code or missing:
        print(output[-1800:], file=sys.stderr, flush=True)
        reason = f"終了コード {code}" if code else "完了条件を確認できません"
        return result("FAIL", reason, elapsed, missing=missing)
    metrics = {}
    if key == "bar":
        for title in BAR_BATCHES:
            try:
                line = next(line for line in output.splitlines() if line.startswith(title + " "))
                raw = json.loads(line[len(title):])
            except (StopIteration, ValueError):
                return result("FAIL", "計測結果を読み取れません", elapsed)
            if not isinstance(raw, dict) or any(type(raw.get(k)) is not int or raw[k] != 0
                                                for k in ("queries", "reads", "rebuilds")):
                return result("FAIL", f"{title} で全件照会・設定再読込・一覧再構築を検出または計測値なし", elapsed)
            if title == "24 tab cycles" and (type(raw.get("lookups")) is not int or not 0 <= raw["lookups"] <= 120):
                return result("FAIL", "タブ開閉の個別照会回数が上限を超えたか、計測値が無効です", elapsed)
            allowed = ("queries", "reads", "rebuilds", "lookups", "labels", "layouts", "taskMs", "medianMs", "p95Ms")
            sample = {k: raw[k] for k in allowed
                      if type(raw.get(k)) in (float, int) and math.isfinite(raw[k]) and raw[k] >= 0}
            if title != "24 title updates" and not (0 <= sample.get("medianMs", -1) <= sample.get("p95Ms", -1)):
                return result("FAIL", f"{title} の応答時間を確認できません", elapsed)
            metrics[title] = sample
    stage = result("PASS", "正常終了・完了条件を確認", elapsed, checks=PROOFS[key], metrics=metrics)
    if key == "bar" and (match := UI_ID.search(output)):
        stage["ui_id"] = match[1]
    return stage


def linux_suites(binary, crx, directory):
    version = subprocess.check_output([binary, "--version"], text=True).split()
    if version[-1] != PIN:
        raise ValueError(f"Chrome for Testing {PIN} required")
    extension = directory / "extension"
    for key, command in [
        ("home", ["node", "browser/home.e2e.cjs", binary]),
        ("omnibox", [sys.executable, "-B", "browser/omnibox_test.py", binary]),
        ("sidebar", ["node", "browser/sidebar.e2e.cjs", binary]),
        ("bar", ["node", "browser/tabbar.e2e.cjs", binary]),
        ("kit", ["node", "tests/passkey-lab/ui-test.cjs", binary]),
        ("stock", ["node", "tests/partitions/check.cjs", "stock", binary, "--core-only"]),
        ("worker", ["node", "tests/partitions/check.cjs", "stock", binary, extension / "unpacked"]),
    ]:
        print(f"RUN {key}", flush=True)
        try:
            if key == "worker":
                extension.mkdir()
                worker_version = PARTITIONS["install_official"](extension, crx)
            # Avoid nesting TMPDIR under the report workspace. Chromium's
            # SingletonSocket path must fit in the Unix socket address.
            with tempfile.TemporaryDirectory(prefix="porta-", dir=directory.parent) as tmp:
                home = Path(tmp)
                env = {**os.environ, "HOME": tmp, "TMPDIR": tmp, "XDG_CONFIG_HOME": str(home / ".config"),
                       "XDG_CACHE_HOME": str(home / ".cache"), "PYTHON": sys.executable}
                prefix = ["xvfb-run", "-a"]
                if key in {"stock", "omnibox"}:
                    prefix += ["env", "PORTA_LIVE_TABS=1"]
                outcome = verdict(key, *execute([*prefix, *command], 240, env))
                if key == "worker" and outcome["status"] == "PASS":
                    outcome["note"] += f"（1Password {worker_version}）"
        except (OSError, subprocess.CalledProcessError, RuntimeError, zipfile.BadZipFile) as exc:
            print(str(exc), file=sys.stderr)
            outcome = result("BLOCKED", "依存ツールまたは検証済み拡張を利用できません")
        outcome["test"] = next((str(arg) for arg in command if str(arg).endswith((".cjs", ".py"))), key)
        yield key, outcome


def execute_update(env, crx=None):
    # A relink can take much longer than the test timeout. Keep Ninja progress
    # visible, and only accept evidence from the test phase of this invocation.
    started = time.monotonic()
    testing = False
    evidence = []
    command = [sys.executable, "-B", "native/build.py", "update"]
    if crx:
        command.extend(["--crx", crx])
    with subprocess.Popen(command, cwd=ROOT, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                          text=True, encoding="utf-8", errors="replace") as proc:
        for line in proc.stdout:
            print(line, end="", flush=True)
            if line.strip() == "Porta AC07 BEGIN":
                testing = True
                evidence.clear()
            elif testing and (line.strip() in ("Porta engine reused", "Porta engine rebuilt") or
                              line.startswith((*NATIVE.values(), "Verified 1Password CRX ")) or
                              STARTUP.match(line) or UI_ID.match(line) or
                              "frame_test.py" in line or "Unreviewed Web Store download" in line):
                evidence.append(line)
    return proc.returncode, "".join(evidence), time.monotonic() - started


def native_results(code, output, duration, *, worker_only=False, update=False):
    # The native runner is sequential. Keep completed stages if, for example,
    # the Web Store changes its signed package after core verification.
    stopped = False
    position = 0
    for key, marker in NATIVE.items():
        if worker_only and key != "native-worker":
            yield key, result("BLOCKED", "再試験の対象外。初回の結果を参照してください")
            continue
        suffix = ".*" if key == "frame" else ""
        found = re.compile("^" + re.escape(marker) + suffix + "$", re.MULTILINE).search(output, position)
        if stopped:
            stage = result("BLOCKED", "前段で停止")
        elif key == "frame" and not found and code and "frame_test.py" not in output:
            stopped = True
            stage = result("BLOCKED", "試験開始を確認できません。端末でビルドと依存関係を確認してください")
        elif key == "native-worker" and "Unreviewed Web Store download" in output:
            stage = result("BLOCKED", "公式拡張のハッシュが未確認のため展開前に停止")
        elif not found or (key == "native-worker" and code):
            stopped = True
            stage = result("FAIL", f"完了未確認・終了コード {code}")
        else:
            stage = result("PASS", "完了条件を確認", checks=[marker])
            if key == "frame":
                # Timings are optional diagnostics, never evidence of a pass.
                if match := UI_ID.search(output):
                    stage["ui_id"] = match[1]
                for name, ms in STARTUP.findall(output):
                    stage.setdefault("startup_ms", {}).setdefault(name, int(ms))
            if key == "native-worker":
                versions = list(VERIFIED_CRX.finditer(output))
                if (len(versions) != 1 or not position <= versions[0].start() < found.start()
                        or versions[0][1] not in APPROVED_VERSIONS):
                    stage = result("FAIL", "検証済みの公式拡張のバージョンを確認できません")
                else:
                    stage["note"] += f"（1Password {versions[0][1]}）"
            position = found.end()
        command = "native/build.py update" if update else "native/build.py test"
        if update and key == "frame":
            modes = re.findall(r"^Porta engine (reused|rebuilt)$", output, re.MULTILINE)
            if len(modes) == 1:
                stage["engine"] = modes[0]
        if worker_only:
            command += " --worker-only"
        stage.update(test=command, total_seconds=round(duration, 1))
        yield key, stage


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--stock", type=Path, help="Pinned Chrome for Testing on Linux")
    mode.add_argument("--native", action="store_true", help="Test the installed Windows or Mac build")
    mode.add_argument("--check", action="store_true", help="Validate case and suite IDs only")
    parser.add_argument("--crx", type=Path, help="Local reviewed 1Password CRX for --stock or --native")
    action = parser.add_mutually_exclusive_group()
    action.add_argument("--worker-only", action="store_true", help="Only AC07-07 on the native build")
    action.add_argument("--update", action="store_true", help="Incrementally rebuild an existing native workspace and test once")
    parser.add_argument("--open-on-success", action="store_true", help="Open Porta after a verified update")
    parser.add_argument("--out", type=Path)
    args = parser.parse_args()
    if args.crx:
        if args.check:
            parser.error("--crx requires --stock or --native")
        args.crx = args.crx.resolve()
    if args.worker_only and not args.native:
        parser.error("--worker-only requires --native")
    if args.update and not args.native:
        parser.error("--update requires --native")
    if args.open_on_success and not args.update:
        parser.error("--open-on-success requires --update")
    if not args.out:
        suffix = "-worker" if args.worker_only else "-update" if args.update else ""
        args.out = ROOT / "out" / ("acceptance" + suffix)
    cases = scenarios(CRITERIA.read_text(encoding="utf8"))
    if args.check:
        print(f"PASS {len(cases)} case definitions; all suite keys accounted for")
        return
    env = dict(os.environ, PYTHONUTF8="1", PYTHONUNBUFFERED="1")
    suites = {key: result(*info) for key, info in OPEN.items()}
    started = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")
    if args.native:
        if sys.platform not in ("win32", "darwin"):
            parser.error("--native requires the Windows or Apple silicon build")
        if args.update:
            print("既存のビルドを差分更新し、一時プロファイルで7件を検証します。", flush=True)
            code, output, duration = execute_update(env, args.crx)
        else:
            print("既存ビルドで専用の一時プロファイルを検証します。再ビルドは行いません。", flush=True)
            command = [sys.executable, "-B", "native/build.py", "test"]
            if args.worker_only:
                command.append("--worker-only")
            if args.crx:
                command.extend(["--crx", args.crx])
            code, output, duration = execute(command, 1200, env)
            if code:
                print(output[-1800:], file=sys.stderr)
        suites.update(native_results(code, output, duration, worker_only=args.worker_only, update=args.update))
        target = "native"
    else:
        if sys.platform != "linux":
            parser.error("--stock requires Linux and Xvfb")
        with tempfile.TemporaryDirectory(prefix="porta-acceptance-") as tmp:
            for key, outcome in linux_suites(args.stock.resolve(strict=True), args.crx, Path(tmp)):
                suites[key] = outcome
                print(outcome["status"], key, outcome["seconds"], flush=True)
        target = "stock"
    applicable = NATIVE if args.native else PROOFS
    if args.worker_only:
        applicable = ["native-worker"]
    failed = any(suites[k]["status"] != "PASS" for k in applicable)
    for key in (PROOFS if args.native else NATIVE):
        suites[key] = result("BLOCKED", "別環境の試験です" if args.native else "Windows・Mac の独自ビルドが必要")
    data = dict(started=started, host=f"{platform.system()} {platform.machine()}", version=PIN,
                target=target, worker_only=args.worker_only, update=args.update, suites=suites, cases=cases)
    write_report(args.out, data)
    for key in applicable:
        if args.native:
            print(suites[key]["status"], key, suites[key]["note"])
    print(args.out / "index.html", flush=True)
    if args.open_on_success and not failed:
        print("AC07 の7件が合格しました。Porta を起動します。", flush=True)
        return subprocess.run([sys.executable, "-B", "native/build.py", "run"], cwd=ROOT, env=env).returncode
    return int(failed)


if __name__ == "__main__":
    sys.exit(main())
