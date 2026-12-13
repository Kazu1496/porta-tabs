// Browser process for a disposable CEF experiment. Use CEF's cefsimple
// entry points for the platform-specific sandbox and process lifecycle.
#include "tests/cefsimple/simple_app.h"

#include <string>

#include "include/cef_command_line.h"
#include "include/cef_request_context.h"
#include "include/cef_request_context_handler.h"
#include "include/views/cef_box_layout.h"
#include "include/views/cef_fill_layout.h"
#include "include/views/cef_panel_delegate.h"
#include "include/views/cef_browser_view.h"
#include "include/views/cef_panel.h"
#include "include/views/cef_window.h"

namespace {
constexpr int kSidebar = 100;
constexpr int kFirst = 101;
constexpr int kSecond = 102;

class ViewStyle : public CefBrowserViewDelegate {
 public:
  ViewStyle(int width, bool chrome) : width_(width), chrome_(chrome) {}
  cef_runtime_style_t GetBrowserRuntimeStyle() override {
    return chrome_ ? CEF_RUNTIME_STYLE_CHROME : CEF_RUNTIME_STYLE_ALLOY;
  }
  CefSize GetPreferredSize(CefRefPtr<CefView>) override {
    return CefSize(width_, 680);
  }
 private:
  const int width_;
  const bool chrome_;
  IMPLEMENT_REFCOUNTING(ViewStyle);
};

class LabWindow : public CefWindowDelegate,
                  public CefClient,
                  public CefDisplayHandler,
                  public CefLifeSpanHandler,
                  public CefRequestHandler {
 public:
  LabWindow(const std::string& base, CefRefPtr<CefRequestContext> ui,
            CefRefPtr<CefRequestContext> work)
      : base_(base), ui_(ui), work_(work) {}
  CefRefPtr<CefDisplayHandler> GetDisplayHandler() override { return this; }
  CefRefPtr<CefLifeSpanHandler> GetLifeSpanHandler() override { return this; }
  CefRefPtr<CefRequestHandler> GetRequestHandler() override { return this; }
  cef_runtime_style_t GetWindowRuntimeStyle() override {
    return compare_ ? CEF_RUNTIME_STYLE_CHROME : CEF_RUNTIME_STYLE_ALLOY;
  }
  CefSize GetPreferredSize(CefRefPtr<CefView>) override {
    return CefSize(1080, 680);
  }
  void OnWindowCreated(CefRefPtr<CefWindow> window) override {
    window->SetTitle("Porta | Chromium lab");
    CefBoxLayoutSettings row;
    row.horizontal = true;
    auto layout = window->SetToBoxLayout(row);
    auto first = CefRequestContext::GetGlobalContext();
    auto stack = CefPanel::CreatePanel(nullptr);
    stack->SetToFillLayout();
    window->AddChildView(stack);
    layout->SetFlexForView(stack, 1);
    // In the optional comparison, the only Chrome view must be attached
    // before the window inherits a theme profile from an Alloy view.
    stack->AddChildView(Page(kFirst, "a", first));
    window->AddChildViewAt(Page(kSidebar, "sidebar", ui_), 0);
    stack->AddChildView(Page(kSecond, "b", work_));
    Select(window, kFirst);
    window->Show();
  }
  void OnTitleChange(CefRefPtr<CefBrowser> browser, const CefString& title) override {
    // Only local sidebar controls can switch views. No arbitrary IPC.
    auto view = CefBrowserView::GetForBrowser(browser);
    if (!view || view->GetID() != kSidebar ||
        browser->GetMainFrame()->GetURL().ToString() != base_ + "sidebar")
      return;
    auto window = view->GetWindow();
    if (!window) return;
    if (title == "finish") {
      window->Close();
      return;
    }
    if (title != "select-a" && title != "select-b") return;
    Select(window, title == "select-a" ? kFirst : kSecond);
    // Observe native visibility; DevTools can keep a hidden page active.
    const bool a = window->GetViewForID(kFirst)->IsDrawn();
    const bool b = window->GetViewForID(kSecond)->IsDrawn();
    browser->GetMainFrame()->ExecuteJavaScript(
        a == b ? "document.body.dataset.drawn='invalid'" :
        a ? "document.body.dataset.drawn='a'" : "document.body.dataset.drawn='b'",
        base_ + "sidebar", 1);
  }
  bool OnBeforeBrowse(CefRefPtr<CefBrowser>, CefRefPtr<CefFrame>,
                      CefRefPtr<CefRequest> request, bool, bool) override {
    return request->GetURL().ToString().find(base_) != 0;
  }
  bool OnBeforePopup(CefRefPtr<CefBrowser>, CefRefPtr<CefFrame>, int,
                     const CefString&, const CefString&, cef_window_open_disposition_t,
                     bool, const CefPopupFeatures&, CefWindowInfo&,
                     CefRefPtr<CefClient>&, CefBrowserSettings&,
                     CefRefPtr<CefDictionaryValue>&, bool*) override {
    return true;
  }
  void OnAfterCreated(CefRefPtr<CefBrowser>) override { ++live_; }
  void OnBeforeClose(CefRefPtr<CefBrowser>) override {
    if (--live_ == 0) CefQuitMessageLoop();
  }
 private:
  CefRefPtr<CefBrowserView> Page(int id, const std::string& path,
                                CefRefPtr<CefRequestContext> context) {
    auto page = CefBrowserView::CreateBrowserView(
        this, base_ + path, CefBrowserSettings(), nullptr, context,
        new ViewStyle(id == kSidebar ? 224 : 856, compare_ && id == kFirst));
    page->SetID(id);
    return page;
  }
  void Select(CefRefPtr<CefWindow> window, int id) {
    for (int current : {kFirst, kSecond}) {
      auto view = window->GetViewForID(current);
      view->SetVisible(current == id);
    }
    window->Layout();
  }
  const std::string base_;
  CefRefPtr<CefRequestContext> ui_, work_;
  const bool compare_ =
      CefCommandLine::GetGlobalCommandLine()->HasSwitch("porta-compare");
  int live_ = 0;
  IMPLEMENT_REFCOUNTING(LabWindow);
};
// Creating a new persistent profile is asynchronous. Views must only be
// attached after their backing profiles have finished initializing.
class Profiles : public CefRequestContextHandler {
 public:
  explicit Profiles(const std::string& base) : base_(base) {}
  void Start() {
    const auto root = CefCommandLine::GetGlobalCommandLine()->GetSwitchValue("porta-root").ToString();
#if defined(OS_WIN)
    const auto prefix = root + "\\";
#else
    const auto prefix = root + "/";
#endif
    CefRequestContextSettings settings;
    CefString(&settings.cache_path) = prefix + "Sidebar";
    ui_ = CefRequestContext::CreateContext(settings, this);
    CefString(&settings.cache_path) = prefix + "Work";
    work_ = CefRequestContext::CreateContext(settings, this);
  }
  void OnRequestContextInitialized(CefRefPtr<CefRequestContext>) override {
    if (++count_ == 2) {
      CefWindow::CreateTopLevelWindow(new LabWindow(base_, ui_, work_));
      ui_ = nullptr;
      work_ = nullptr;
    }
  }
 private:
  const std::string base_;
  int count_ = 0;
  CefRefPtr<CefRequestContext> ui_, work_;
  IMPLEMENT_REFCOUNTING(Profiles);
};
}  // namespace

SimpleApp::SimpleApp() = default;
void SimpleApp::OnContextInitialized() {
  auto line = CefCommandLine::GetGlobalCommandLine();
  auto port = line->GetSwitchValue("porta-port").ToString();
  if (port.empty() || port.find_first_not_of("0123456789") != std::string::npos) {
    CefQuitMessageLoop();
    return;
  }
  CefRefPtr<Profiles> profiles = new Profiles("http://localhost:" + port + "/");
  profiles->Start();
}
CefRefPtr<CefClient> SimpleApp::GetDefaultClient() { return nullptr; }
