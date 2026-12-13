// Only the isolated extension worker in the compatibility experiment. Never
// install this script in a page or expose Node/Electron to the extension.
require('electron').contextBridge.executeInMainWorld({
  func: () => {
    if (location.protocol !== 'chrome-extension:' || !globalThis.browser || !globalThis.chrome)
      return;
    // Chromium exposes two separate namespaces. The adapter only extends chrome.
    for (const name of [
      'windows',
      'contextMenus',
      'notifications',
      'webNavigation',
      'action',
      'commands',
      'downloads',
      'privacy',
      'permissions',
    ]) {
      if (browser[name] === undefined && typeof chrome[name] === 'object')
        browser[name] = chrome[name];
    }
  },
});
