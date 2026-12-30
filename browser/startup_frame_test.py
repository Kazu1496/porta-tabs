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
#include <charconv>
#include <string_view>
namespace base {
bool StringToInt(std::string_view str, int* out) {
  auto end = str.data() + str.size();
  auto result = std::from_chars(str.data(), end, *out);
  return result.ec == std::errc() && result.ptr == end;
}
}
#include <memory>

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
    cpp += section("  raw_ptr<views::View> loading_", "  GURL page_;")
    cpp += section("  bool bar_ready_", "  base::ScopedObservation<")
    cpp += section("  bool ready_", "  std::vector<base::WeakPtr<")
    cpp += section("  int Width() const {", "  bool HitGrip(")
    cpp += section("  void FinishStartup()", "  class BarObserver final")
    cpp += section("  void SetBarReady(", "  static void Trace(")
    cpp += section("  void SetReady(", "  void PrimaryMainFrameRenderProcessGone(")
    cpp += "  void Signal(Url url) {\n"
    cpp += section('    int width = 206;', '    } else if (ready_ && url.ref().starts_with("child-"))')
    cpp += r"""
    }
  }
};
#include <string>
#include <vector>
struct GURL {
  int site;
  bool SchemeIsHTTPOrHTTPS() const { return site > 0; }
  GURL GetWithoutRef() const { return *this; }
  bool operator==(const GURL&) const = default;
};
namespace url {
struct Origin {
  GURL site;
  GURL GetURL() const { return site; }
  static Origin Create(GURL page) { return {page}; }
};
}
namespace content {
struct ServiceWorkerContext {};
struct Partition {
  ServiceWorkerContext context;
  bool known = true;
  ServiceWorkerContext* GetServiceWorkerContext() { return &context; }
  bool GetConfig() { return known; }
};
struct RenderFrameHost {
  Partition* storage;
  int origin;
  Partition* GetStoragePartition() { return storage; }
  RenderFrameHost* GetMainFrame() { return this; }
  url::Origin GetLastCommittedOrigin() { return {{origin}}; }
};
struct WebContents {
  int id;
  RenderFrameHost frame;
  RenderFrameHost* GetPrimaryMainFrame() { return &frame; }
};
struct MessagePortProvider {
  static void PostMessageToFrame(std::u16string& inbox, const url::Origin* sender,
                                 const url::Origin* receiver, const std::u16string& msg) {
    assert(sender->site.site == -1 && receiver->site.site == -1 && inbox.empty());
    inbox = msg;
  }
};
}
namespace sessions {
struct SessionTabHelper {
  int value;
  int id() const { return value; }
  static SessionTabHelper IdForTab(content::WebContents* tab) { return {tab->id}; }
};
}
namespace base {
std::u16string NumberToString16(int id) { return std::u16string(1, u'0' + id); }
}
std::string PortaSessionId(bool known) { return known ? "porta:work" : "porta:other"; }
struct AlertFrame {
  bool ready_ = true;
  GURL page_{-1}, current{-1};
  std::vector<content::WebContents*> tabs;
  content::WebContents* active = nullptr;
  std::u16string inbox;
  AlertFrame *host_ = this, *owner_ = this;
  AlertFrame* host_contents() { return this; }
  AlertFrame* browser() { return this; }
  AlertFrame* GetTabStripModel() { return this; }
  GURL GetLastCommittedURL() { return current; }
  std::u16string& GetPrimaryPage() { return inbox; }
  int count() { return static_cast<int>(tabs.size()); }
  content::WebContents* GetWebContentsAt(int index) { return tabs.at(index); }
  content::WebContents* GetActiveWebContents() { return active; }
"""
    cpp += section("  void OnPortaAlert(", "  void OpenChild(")
    cpp += r"""
};
void CheckAlerts() {
  content::Partition one, two;
  content::WebContents a{1,{&one,10}}, b{2,{&two,10}}, c{3,{&two,10}};
  AlertFrame f;
  f.tabs = {&a, &b, &c};
  f.active = &a;
  auto check = [&](auto* partition, content::RenderFrameHost* source, int origin, std::u16string expected) {
    f.inbox.clear();
    f.OnPortaAlert(partition->GetServiceWorkerContext(), source, {origin});
    assert(f.inbox == expected);
  };
  check(&two, &c.frame, 10, u"porta-alert:3");
  check(&one, &c.frame, 10, u"");
  check(&two, nullptr, 10, u"porta-alert:2");
  f.active = &c;
  check(&two, nullptr, 10, u"porta-alert:3");
  check(&two, &b.frame, 10, u"porta-alert:2");
  check(&two, nullptr, 11, u"");
  f.tabs.pop_back();
  check(&two, &c.frame, 10, u"");
  two.known = false;
  check(&two, nullptr, 10, u"");
  f.current = {22};
  check(&one, &a.frame, 10, u"");
  f.current = f.page_;
  f.ready_ = false;
  check(&one, &a.frame, 10, u"");
}
int main() {
  CheckAlerts();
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
    f.Signal({"wide-328"});
    f.Layout(0, 0, 132);
    assert(f.Width() == 328 && f.panel.rect.w == 328 && f.bar.rect.x == 328);
    f.Signal({"modal"});
    f.Layout(0, 0, 132);
    assert(f.Width() == 328 && f.panel.rect.w == 1280);
    f.Signal({"wide-328"});
    for (auto invalid : {"wide-175", "wide-421", "wide-200x", "wide--99", "wide-0"}) {
      f.Signal({invalid});
      assert(f.Width() == 328);
    }
    f.window.size = 800;
    assert(f.Width() == 240);
    f.window.size = 720;
    assert(f.Width() == 0);
    f.window.size = 1280;
    assert(f.Width() == 328);
    f.Signal({"wide"});
    assert(f.Width() == 206);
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
    print("PASS sidebar bounds and notification routing with simulated native tabs and partitions")
    print("PASS native startup cover, delayed or missing tab bar and narrow restart notice")


if __name__ == "__main__":
    check(Path(sys.argv[1]))
