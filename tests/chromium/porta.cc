// Browser process for a disposable CEF experiment. Use CEF's cefsimple
// entry points for the platform-specific sandbox and process lifecycle.
#include "tests/cefsimple/simple_app.h"

#include <string>

#include "include/cef_command_line.h"
#include "include/cef_request_context.h"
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
  explicit ViewStyle(int width) : width_(width) {}
  cef_runtime_style_t GetBrowserRuntimeStyle() override {
    return CEF_RUNTIME_STYLE_ALLOY;
  }
  CefSize GetPreferredSize(CefRefPtr<CefView>) override {
    return CefSize(width_, 680);
  }
 private:
  const int width_;
  IMPLEMENT_REFCOUNTING(ViewStyle);
};

class LabWindow : public CefWindowDelegate,
                  public CefClient,
                  public CefDisplayHandler,
                  public CefLifeSpanHandler,
                  public CefRequestHandler {
 public:
  explicit LabWindow(const std::string& base) : base_(base) {}
  CefRefPtr<CefDisplayHandler> GetDisplayHandler() override { return this; }
  CefRefPtr<CefLifeSpanHandler> GetLifeSpanHandler() override { return this; }
  CefRefPtr<CefRequestHandler> GetRequestHandler() override { return this; }
  cef_runtime_style_t GetWindowRuntimeStyle() override {
    return CEF_RUNTIME_STYLE_ALLOY;
  }
  CefSize GetPreferredSize(CefRefPtr<CefView>) override {
    return CefSize(1080, 680);
  }
  void OnWindowCreated(CefRefPtr<CefWindow> window) override {
    window->SetTitle("Porta | Chromium lab");
    CefBoxLayoutSettings row;
    row.horizontal = true;
    auto layout = window->SetToBoxLayout(row);
    auto command = CefCommandLine::GetGlobalCommandLine();
    CefRequestContextSettings isolated;
    CefString(&isolated.cache_path) =
        command->GetSwitchValue("porta-root").ToString() + "/Work";
    auto first = CefRequestContext::GetGlobalContext();
    auto second = CefRequestContext::CreateContext(isolated, nullptr);
    // The sidebar is not part of either site's profile.
    auto ui = CefRequestContext::CreateContext(CefRequestContextSettings(), nullptr);
    window->AddChildView(Page(kSidebar, "sidebar", ui));
    auto stack = CefPanel::CreatePanel(nullptr);
    stack->SetToFillLayout();
    window->AddChildView(stack);
    layout->SetFlexForView(stack, 1);
    stack->AddChildView(Page(kFirst, "a", first));
    stack->AddChildView(Page(kSecond, "b", second));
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
    if (title == "select-a") Select(window, kFirst);
    if (title == "select-b") Select(window, kSecond);
    if (title == "finish") window->Close();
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
        new ViewStyle(id == kSidebar ? 224 : 856));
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
  int live_ = 0;
  IMPLEMENT_REFCOUNTING(LabWindow);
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
  CefWindow::CreateTopLevelWindow(new LabWindow("http://localhost:" + port + "/"));
}
CefRefPtr<CefClient> SimpleApp::GetDefaultClient() { return nullptr; }
