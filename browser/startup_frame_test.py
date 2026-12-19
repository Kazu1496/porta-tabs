"""Exercise the patched PortaFrame signals and layout without building Chromium."""
from pathlib import Path
import subprocess
import sys
import tempfile


def check(path):
    frame = path.read_text(encoding="utf8").split("class PortaFrame final", 1)[1]

    def section(start, end):
        first = frame.index(start)
        return frame[first:frame.index(end, first)]

    cpp = r"""
#include <algorithm>
#include <cassert>
#include <memory>
#include <string_view>
namespace gfx {
struct Point { int x, y; };
struct Rect {
  int x = 0, y = 0, w = 0, h = 0;
  bool Contains(Point p) const { return p.x >= x && p.x < x + w && p.y >= y && p.y < y + h; }
  void SetRect(int a, int b, int c, int d) { *this = {a, b, c, d}; }
};
}
namespace views {
struct View {
  gfx::Rect rect;
  bool visible = false;
  bool GetVisible() const { return visible; }
  void SetVisible(bool value) { visible = value; }
  void SetBoundsRect(gfx::Rect r) { rect = r; }
  void SetBounds(int x, int y, int w, int h) { rect = {x, y, w, h}; }
  gfx::Rect bounds() const { return rect; }
  void RemoveAllChildViews() {}
  void RequestFocus() {}
};
}
struct Window {
  int size = 1280;
  int width() const { return size; }
  int height() const { return 720; }
  bool IsFullscreen() const { return false; }
  Window* toolbar() { return this; }
  struct Minimum { int width() const { return 400; } };
  Minimum GetMinimumSize() { return {}; }
  void* GetActiveWebContents() { return nullptr; }
  void InvalidateLayout() {}
  int removals = 0;
  int RemoveChildViewT(views::View*) { return ++removals; }
};
struct Host {
  Host* host_contents() { return this; }
  Host* GetRenderWidgetHostView() { return this; }
  void SetBackgroundColor(int) {}
};
constexpr int SK_ColorTRANSPARENT = 0;
template<class T> using raw_ptr = std::unique_ptr<T>;
struct Url { std::string_view hash; auto ref() const { return hash; } };
struct Frame {
  Window window, *owner_ = &window;
  Host host, *host_ = &host;
  views::View panel, bar, account;
  views::View *panel_ = &panel, *bar_ = &bar, *account_ = &account;
  int startup_deadline_ = 1;
  void UpdateAccount(void*) {}
  void Trace(const char*) {}
  Frame() { loading_ = std::make_unique<views::View>(); }
"""
    cpp += section("  raw_ptr<views::View> loading_", "  const GURL page_;")
    cpp += section("  bool bar_ready_", "  base::ScopedObservation<")
    cpp += section("  bool ready_", "  std::vector<base::WeakPtr<")
    cpp += section("  int Width() const {", "  bool HitGrip(")
    cpp += section("  void FinishStartup()", "  class BarObserver final")
    cpp += section("  void SetBarReady(", "  static void Trace(")
    cpp += section("  void SetReady(", "  void PrimaryMainFrameRenderProcessGone(")
    cpp += "  void Signal(Url url) {\n"
    cpp += section('    if (url.ref() == "rail"', '    } else if (ready_ && url.ref().starts_with("child-"))')
    cpp += r"""
    }
  }
};
int main() {
  enum Stage { before_panel, before_restore, during_restore, after_restore };
  for (Stage ready_at : {before_panel, before_restore, during_restore, after_restore}) {
    Frame f;
    if (ready_at == before_panel) f.SetBarReady(true);
    f.Signal({"wide"});
    if (ready_at == before_restore) f.SetBarReady(true);
    f.Layout(0, 0, 132);
    assert(f.window.removals == 0 && f.Hit({900, 80}));
    assert(!f.bar.visible && !f.panel.visible);
    f.Signal({"modal"});
    if (ready_at == during_restore) f.SetBarReady(true);
    f.Layout(0, 0, 132);
    assert(!f.bar.visible && f.panel.visible && f.panel.rect.w == 1280);
    f.Signal({"wide"});
    if (ready_at == after_restore) {
      f.Layout(0, 0, 132);
      assert(f.window.removals == 0 && f.Hit({900, 80}));
      assert(!f.panel.visible && !f.bar.visible && f.Width() > 0);
      f.SetBarReady(true);
    }
    f.Layout(0, 0, 132);
    assert(!f.Hit({900, 80}) && f.window.removals == 1);
    assert(f.bar.visible && f.panel.visible && f.panel.rect.w == 206);
    f.Signal({"modal"});
    f.Layout(0, 0, 132);
    assert(f.bar.visible && f.panel.rect.w == 1280);
    f.Signal({"rail"});
    f.Layout(0, 0, 132);
    assert(f.bar.visible && f.panel.rect.w == 60);
  }
  for (bool timed_out_during_restore : {false, true}) {
    Frame f;
    f.Signal({"wide"});
    f.Signal({"modal"});
    if (timed_out_during_restore) f.OnStartupTimeout();
    assert(f.window.removals == 0);
    f.Signal({"wide"});
    if (!timed_out_during_restore) f.OnStartupTimeout();
    f.Layout(0, 0, 132);
    assert(!f.Hit({900, 80}) && f.window.removals == 1 && f.Width() == 0);
    f.SetBarReady(true);
    assert(f.window.removals == 1 && f.Width() == 206);
  }
  for (bool late : {false, true}) {
    Frame narrow;
    narrow.window.size = 360;
    if (late) narrow.OnStartupTimeout();
    narrow.Signal({"wide"});
    if (!late) narrow.Signal({"modal"});
    narrow.Signal({"startup-error"});
    narrow.Layout(80, 32, 0);
    assert(narrow.panel.visible && narrow.panel.rect.w == 360);
    narrow.Signal({"wide"});
    narrow.Layout(80, 32, 0);
    assert(!narrow.panel.visible && narrow.Width() == 0);
  }
}
"""
    with tempfile.TemporaryDirectory() as directory:
        exe = Path(directory) / "frame"
        subprocess.run(["c++", "-std=c++20", "-x", "c++", "-", "-o", exe], input=cpp, text=True, check=True)
        subprocess.run([exe], cwd=directory, check=True)
    print("PASS native startup cover, delayed or missing tab bar and narrow restart notice")


if __name__ == "__main__":
    check(Path(sys.argv[1]))
