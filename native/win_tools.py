"""Locate Chromium's Windows build inputs and optionally open Microsoft setup."""
from __future__ import annotations

from dataclasses import dataclass
import os
from pathlib import Path
import subprocess
import sys
import tempfile

VS_URL = "https://aka.ms/vs/18/stable/vs_buildtools.exe"
SDK_URL = "https://go.microsoft.com/fwlink/?linkid=2370315"
CPP = ("Microsoft.VisualStudio.Component.VC.Tools.x86.x64",
       "Microsoft.VisualStudio.Component.VC.ATL",
       "Microsoft.VisualStudio.Component.VC.ATLMFC")
SDK_VERSION = "10.0.28000.0"
SDK_FILES = (f"Include/{SDK_VERSION}/um/Windows.h", f"Lib/{SDK_VERSION}/um/x64/kernel32.lib",
             f"bin/{SDK_VERSION}/x64/rc.exe")


def windows_kits(base):
    import winreg
    for view in (winreg.KEY_WOW64_32KEY, winreg.KEY_WOW64_64KEY):
        try:
            with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\Microsoft\Windows Kits\Installed Roots",
                                0, winreg.KEY_READ | view) as key:
                return Path(winreg.QueryValueEx(key, "KitsRoot10")[0])
        except FileNotFoundError:
            continue
    return base / "Windows Kits/10"


def installation(installer, *, require_cpp):
    vswhere = installer / "vswhere.exe"
    if not vswhere.is_file():
        return None
    args = [vswhere, "-latest", "-products", "*", "-version", "[18.0,19.0)", "-utf8"]
    if require_cpp:
        args.extend(["-requires", *CPP])
    value = subprocess.check_output([*args, "-property", "installationPath"], encoding="utf-8-sig").strip()
    return Path(value) if value else None


@dataclass(frozen=True)
class Tools:
    installer: Path
    vs: Path | None
    kits: Path

    @property
    def sdk(self):
        return all((self.kits / relative).is_file() for relative in SDK_FILES)

    @property
    def debugging(self):
        # build/vs_toolchain.py copies this DLL from the SDK's Debuggers directory.
        return (self.kits / "Debuggers/x64/dbghelp.dll").is_file()

    def require(self):
        missing = []
        if not self.vs:
            missing.append("Visual Studio 2026 または Build Tools 2026 の C++ x64/x86、MFC・ATL")
        if not self.sdk:
            missing.append(f"Windows 11 SDK 10.0.28000.2270（確認先 {self.kits}）")
        if not self.debugging:
            missing.append("Debugging Tools for Windows（Windows SDK の追加機能）")
        if missing:
            raise RuntimeError("次の開発ツールを確認できません。\n・" + "\n・".join(missing) +
                               "\nPorta-Setup-Windows.cmd で不足分を確認できます。")
        print(f"Visual Studio 2026   {self.vs}\nWindows SDK   {self.kits}")
        # Chromium probes default directories unless given these per-process hints.
        return {"vs2026_install": str(self.vs), "GYP_MSVS_OVERRIDE_PATH": str(self.vs),
                "WINDOWSSDKDIR": str(self.kits)}


def detect():
    base = Path(os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)"))
    installer = base / "Microsoft Visual Studio/Installer"
    return Tools(installer, installation(installer, require_cpp=True), windows_kits(base))


def windows_tools():
    return detect().require()


def visual_studio_setup(tools):
    existing = installation(tools.installer, require_cpp=False)
    if existing:
        # Leave all unrelated workloads and the selected VS edition in place.
        program = tools.installer / "setup.exe"
        args = ["modify", "--installPath", str(existing)]
    else:
        program = VS_URL
        args = ["--wait", "--add", "Microsoft.VisualStudio.Workload.VCTools"]
    for component in CPP:
        args.extend(["--add", component])
    return program, args


# No script policy override or automatic acceptance of installation terms.
# Only the signed Microsoft installer handles elevation and system changes.
START_MICROSOFT = r"""
$ErrorActionPreference = 'Stop'
$exe = $env:PORTA_INSTALLER
$signature = Get-AuthenticodeSignature -LiteralPath $exe
if ($signature.Status -ne 'Valid' -or
    $signature.SignerCertificate.GetNameInfo([System.Security.Cryptography.X509Certificates.X509NameType]::SimpleName, $false) -ne 'Microsoft Corporation') {
    throw 'Expected a valid Microsoft Corporation signature.'
}
$options = @{FilePath=$exe; Wait=$true; PassThru=$true}
if ($env:PORTA_INSTALLER_ARGS) { $options['ArgumentList'] = $env:PORTA_INSTALLER_ARGS }
$process = Start-Process @options
exit $process.ExitCode
"""


def open_installer(program, args):
    print(f"Microsoft セットアップ   {program}", flush=True)
    if input("セットアップ画面を開きますか？ [y/N] ").strip().lower() != "y":
        return False
    system = Path(os.environ["SystemRoot"]) / "System32"
    with tempfile.TemporaryDirectory(prefix="PortaSetup-") as temp:
        if program in (VS_URL, SDK_URL):
            exe = Path(temp) / ("vs_BuildTools.exe" if program == VS_URL else "winsdksetup.exe")
            subprocess.run([system / "curl.exe", "--proto", "=https", "--retry", "2", "--max-time", "180",
                            "-fsSL", program, "-o", exe], check=True)
        else:
            exe = program
        env = {**os.environ, "PORTA_INSTALLER": str(exe),
               "PORTA_INSTALLER_ARGS": subprocess.list2cmdline(args)}
        result = subprocess.run([system / "WindowsPowerShell/v1.0/powershell.exe", "-NoProfile",
                                 "-NonInteractive", "-Command", START_MICROSOFT], env=env, cwd=temp)
    if result.returncode in (3010, 1641):
        print("Windows の再起動後に Porta-Setup-Windows.cmd を再度開いてください。")
        return False
    if result.returncode:
        raise RuntimeError(f"セットアップを完了できませんでした（終了コード {result.returncode}）。"
                           "署名エラー時は実行せず、native\\README.md を確認してください。")
    return True


def setup():
    tools = detect()
    if not tools.vs:
        print("Visual Studio 2026 の C++ x64/x86、ATL、MFC を選択します。"
              "既存の 2026 がなければ Build Tools 版を使います。"
              "Microsoft の画面で項目と使用条件を確認してください。")
        if not open_installer(*visual_studio_setup(tools)):
            return
        tools = detect()
        if not tools.vs:
            raise RuntimeError("C++、MFC、ATL を確認できません。Visual Studio Installer の「変更」を確認してください。")
    if not tools.sdk:
        print("Windows 11 SDK 10.0.28000.2270 をこの PC にインストールします。"
              "Desktop C++ の x86・x64 と「Debugging Tools for Windows」にチェックを入れてください。")
        if not open_installer(SDK_URL, []):
            return
        tools = detect()
    if tools.sdk and not tools.debugging:
        print("インストール済みの Windows Software Development Kit (10.0.28000 系) の「変更」で"
              "「Debugging Tools for Windows」を追加してください。完了後、メニュー 1 で再確認できます。")
        if input("「プログラムと機能」を開きますか？ [y/N] ").strip().lower() == "y":
            os.startfile(str(Path(os.environ["SystemRoot"]) / "System32/appwiz.cpl"))
        return
    tools.require()
    print("Windows 開発ツールを確認しました。Porta-Native.cmd の 1 で事前確認後、2 で開始できます。")


if __name__ == "__main__":
    if sys.platform != "win32":
        sys.exit("Windows 11 x64 で実行してください。")
    try:
        setup()
    except (EOFError, RuntimeError, OSError, subprocess.CalledProcessError) as error:
        sys.exit(f"Porta の準備を停止しました。{error}")
