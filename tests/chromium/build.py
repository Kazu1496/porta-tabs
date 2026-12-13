"""Build the Windows/macOS experiment in a disposable directory, never the product."""
import hashlib
from pathlib import Path
import platform
import shutil
import subprocess
import sys
import tarfile
import tempfile

HERE = Path(__file__).resolve().parent
CEF = "cef_binary_156.0.34+g69a489b+chromium-156.0.8078.129"
TARGETS = {
    "win32": ("windows64", "02bf9ac8256d3f85fb950b5ed2b64a14303592450bca899aab395d4184204f93",
              "cefsimple_win.cc", "cefsimple.exe"),
    "darwin": ("macosarm64", "435b94556f6ea969a13f32f44d9ad783d4dbb6fce3b8c456623ea7e9143c3c79",
               "cefsimple_mac.mm", "cefsimple.app/Contents/MacOS/cefsimple"),
}


def run(*args):
    subprocess.run(args, check=True, timeout=120 if args[0] == "node" else 1200)


def build(root):
    target, digest, entry, executable = TARGETS[sys.platform]
    if platform.machine().lower() not in (["arm64"] if sys.platform == "darwin" else ["amd64", "x86_64"]):
        raise RuntimeError("Unexpected CPU architecture")
    archive = root / "cef.tar.xz"
    name = f"{CEF}_{target}.tar.xz".replace("+", "%2B")
    run("curl", "--proto", "=https", "-fsSL", "--max-time", "300", "--retry", "2",
        "https://cef-builds.spotifycdn.com/" + name, "-o", archive)
    with archive.open("rb") as src:
        if hashlib.file_digest(src, "sha256").hexdigest() != digest:
            raise RuntimeError("Unexpected CEF archive")
    source = root / "cef"
    if sys.platform == "win32":
        # The Windows runner's tar stalls on this XZ archive.
        with tarfile.open(archive, "r:xz") as package:
            package.extractall(root, filter="data")
        (root / f"{CEF}_{target}").rename(source)
    else:
        source.mkdir()
        run("tar", "-xf", archive, "-C", source, "--strip-components=1")
    # Retain the upstream platform entry points, app bundle and sandbox setup.
    sample = source / "tests/cefsimple"
    shutil.copyfile(HERE / "porta.cc", sample / "simple_app.cc")
    main = sample / entry
    code = main.read_text()
    marker = "CefSettings settings;"
    if code.count(marker) != 1:
        raise RuntimeError("Unexpected CEF entry point")
    main.write_text(code.replace(marker, marker + """
    const auto root = command_line->GetSwitchValue("porta-root");
    if (root.empty()) return 1;
    CefString(&settings.root_cache_path) = root;
    CefString(&settings.cache_path) = root;
"""))
    if sys.platform == "win32":
        # MSVC otherwise parses these headers for hundreds of wrapper units.
        with (source / "libcef_dll/CMakeLists.txt").open("a") as cmake:
            cmake.write("\ntarget_precompile_headers(libcef_dll_wrapper PRIVATE "
                        "<vector> <map> <memory> <string> <set> <algorithm> <utility>)\n")
    out = root / "build"
    generator = (["-G", "Visual Studio 17 2022", "-A", "x64"] if sys.platform == "win32"
                 else ["-G", "Ninja", "-DPROJECT_ARCH=arm64"])
    run("cmake", "-S", source, "-B", out, *generator, "-DCMAKE_BUILD_TYPE=Release", "-DUSE_SANDBOX=ON")
    run("cmake", "--build", out, "--config", "Release", "--target", "cefsimple", "--parallel", "4")
    binary = out / "tests/cefsimple/Release" / executable
    if not binary.is_file():
        raise RuntimeError("Browser build missing")
    return binary


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="porta-cef-") as tmp:
        root = Path(tmp)
        binary = build(root)
        sys.path.insert(0, str(HERE.parent / "extension"))
        from run import unpack
        unpack(root)
        run("node", HERE / "check.cjs", binary, root / "unpacked")
        if "--compare" in sys.argv:
            run("node", HERE / "check.cjs", binary, root / "unpacked", "--compare")
