"""Read-only distribution tools. Never start the app or print certificate identities."""
import argparse
import os
from pathlib import Path
import re
import stat
import subprocess
import sys

import launcher
import win_tools


def powershell():
    return [str(Path(os.environ.get("SystemRoot", r"C:\Windows")) /
                "System32/WindowsPowerShell/v1.0/powershell.exe"),
            "-NoLogo", "-NoProfile", "-NonInteractive", "-Command"]


def signtool():
    base = Path(os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)"))
    return win_tools.windows_kits(base) / "bin" / win_tools.SDK_VERSION / "x64/signtool.exe"


def capture(args, **options):
    # Tool output can contain account names, certificate subjects, or full paths.
    return subprocess.run(args, check=True, stdin=subprocess.DEVNULL, capture_output=True,
                          timeout=60, **options).stdout


# Query the store directly, including only code-signing identities with a private key.
WIN_IDENTITIES = r"""
$ErrorActionPreference = 'Stop'
$now = Get-Date
Get-ChildItem -Path Cert:\CurrentUser\My -CodeSigningCert |
    Where-Object { $_.HasPrivateKey -and $_.NotBefore -le $now -and $_.NotAfter -gt $now } |
    ForEach-Object { $_.Thumbprint }
"""


def identities(system):
    if system == "win32":
        data = capture([*powershell(), WIN_IDENTITIES])
        lines = data.decode("ascii").splitlines()
        if any(not re.fullmatch(r"[a-fA-F0-9]{40}", line) for line in lines):
            raise ValueError("証明書一覧の形式を確認できません。")
        return {line.upper() for line in lines}
    data = capture(["/usr/bin/security", "find-identity", "-v", "-p", "codesigning"])
    return {key.decode("ascii").upper() for key in re.findall(
        rb'^\s*\d+\)\s+([A-Fa-f0-9]{40})\s+"Developer ID Application: ', data, re.M)}


def doctor(system):
    win = system == "win32"
    tools = ["SignTool"] if win else ["codesign", "spctl", "notarytool", "stapler"]
    ready = True
    for tool in tools:
        try:
            if win:
                found = signtool().is_file()
            elif tool in ("notarytool", "stapler"):
                found = bool(capture(["/usr/bin/xcrun", "--find", tool]).strip())
            else:
                found = Path("/usr/sbin/spctl" if tool == "spctl" else "/usr/bin/codesign").is_file()
        except (OSError, subprocess.SubprocessError):
            found = False
        print("確認済み" if found else "未検出", tool)
        ready &= found
    label = "コード署名証明書（現在のユーザー）" if win else "Developer ID Application"
    try:
        count = len(identities(system))
        print(f"{label} の候補は {count} 件です。")
        ready &= count > 0
    except (OSError, ValueError, subprocess.SubprocessError):
        print(f"{label} を照会できませんでした。")
        ready = False
    if not ready:
        print("未確認の項目があります。docs/signing.md の準備手順をご覧ください。")
    print("署名・公証・アップロードは行っていません。配布可否は判定していません。")
    return 0 if ready else 1


def linked(path):
    info = path.lstat()
    return stat.S_ISLNK(info.st_mode) or bool(
        getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT)


def windows_files(app):
    def fail(error):
        raise error

    # Fail on unreadable directories and reject reparse points before descending.
    for root, dirs, files in os.walk(app, onerror=fail):
        for name in dirs + files:
            path = Path(root) / name
            if linked(path):
                raise ValueError("Windows 配布物にリンクが含まれています。")
        for name in files:
            path = Path(root) / name
            if path.suffix.lower() in {".exe", ".dll", ".pyd"}:
                yield path


def checked_tool(label, args, **options):
    try:
        return capture(args, **options)
    except (OSError, subprocess.SubprocessError):
        raise RuntimeError(f"{label} の検証に失敗しました。") from None


def verify_windows(app, thumbprint):
    if not re.fullmatch("[0-9A-Fa-f]{40}", thumbprint):
        raise ValueError("発行元の証明書の拇印を40桁の16進数で指定してください。")
    exe = app / "Porta.exe"
    browser = launcher.packaged(exe, "win32")
    files = set(windows_files(app))
    images = {f for f in files if f.name.lower() == "chrome.dll" and browser.parent in f.parents}
    if len(images) != 1:
        raise ValueError("Porta の chrome.dll を特定できません。")
    owned = {exe, browser, launcher.workspace.engine_image(browser, "win32")}
    if not owned <= files:
        raise ValueError("Porta 本体または Chromium が不足しています。")
    tool = signtool()
    signer = ("$ErrorActionPreference = 'Stop'; "
              "$signature = Get-AuthenticodeSignature -LiteralPath $env:PORTA_CHECK_FILE; "
              "if ($signature.Status -ne 'Valid' -or $signature.SignatureType -ne 'Authenticode') {exit 1}; "
              "$signature.SignerCertificate.Thumbprint")
    for path in sorted(files):
        # Exit code 2 (warning, including a missing timestamp) must fail too.
        checked_tool(f"SignTool（{path.name}）", [tool, "verify", "/pa", "/all", "/tw", path])
        if path in owned:
            cert = checked_tool("発行元", [*powershell(), signer],
                                env={**os.environ, "PORTA_CHECK_FILE": str(path)})
            if cert.strip().upper() != thumbprint.upper().encode("ascii"):
                raise ValueError("Porta または Chromium の発行元が一致しません。")


def verify_mac(app, team):
    if not re.fullmatch("[A-Z0-9]{10}", team):
        raise ValueError("Apple Team ID を10桁の英大文字と数字で指定してください。")
    # Apple anchor, Developer ID intermediate and Developer ID Application leaf.
    requirement = ("anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists"
                   " and certificate leaf[field.1.2.840.113635.100.6.1.13] exists"
                   f' and certificate leaf[subject.OU] = "{team}"')
    engine = app / "Contents/Frameworks/Chromium.app"
    for binary in (app / "Contents/MacOS/Porta", engine / "Contents/MacOS/Chromium"):
        if not binary.is_file() or binary.is_symlink():
            raise ValueError("Porta または Chromium の実行ファイルが不足しています。")
    for item in (engine, app):
        if item.is_symlink() or not item.is_dir():
            raise ValueError("Porta.app または Chromium.app が不足しています。")
        checked_tool(item.name, ["/usr/bin/codesign", "--verify", "--deep", "--strict",
                                 "--all-architectures", "-R", "=" + requirement, item])
    checked_tool("公証チケット", ["/usr/bin/xcrun", "stapler", "validate", app])
    checked_tool("Gatekeeper", ["/usr/sbin/spctl", "--assess", "--type", "execute", app])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--verify", type=Path, help="展開済みの Porta フォルダーまたは Porta.app")
    parser.add_argument("--publisher", help="信頼済みの証明書の拇印（Windows）または Team ID（Mac）")
    args = parser.parse_args()
    if (args.verify is None) != (args.publisher is None):
        parser.error("--verify と --publisher を両方指定してください。")
    system = launcher.host()
    if args.verify is None:
        return doctor(system)
    if not args.verify.is_dir() or linked(args.verify):
        raise ValueError("展開済みのアプリを指定してください。")
    verify = verify_windows if system == "win32" else verify_mac
    verify(args.verify.resolve(strict=True), args.publisher)
    print("PASS 配布用の署名を確認しました。アプリの動作試験は別途必要です。")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (ValueError, RuntimeError) as error:
        sys.exit(str(error))
    except (OSError, subprocess.SubprocessError):
        sys.exit("署名の検証に失敗しました。ツール、証明書、タイムスタンプ、公証の状態を確認してください。")
