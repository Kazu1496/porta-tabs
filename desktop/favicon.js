'use strict';
// Only fetch icons declared by the site, inside its own renderer. The sandbox,
// mixed-content checks and CORS still apply. No third-party favicon service.
function readIcon(candidates) {
  return (async () => {
    for (const src of candidates) {
      try {
        const image = new Image();
        image.crossOrigin = 'anonymous';
        image.referrerPolicy = 'no-referrer';
        image.src = src;
        await Promise.race([image.decode(), new Promise((_, reject) => setTimeout(reject, 3500))]);
        if (!image.naturalWidth) continue;
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 48;
        canvas.getContext('2d').drawImage(image, 0, 0, 48, 48);
        return canvas.toDataURL('image/png');
      } catch {}
    }
    return '';
  })();
}
function observe(t, store, notify) {
  const wc = t.wc;
  let revision = 0,
    declared = [];
  const update = async (urls) => {
    const current = ++revision;
    const page = wc.getURL();
    if (!/^https?:/.test(page)) return;
    const src = [
      ...new Set([
        ...urls
          .filter((u) => u.length < 65536 && /^(https?:\/\/|data:image\/)/.test(u))
          .slice(0, 4),
        new URL('/favicon.ico', page).href,
      ]),
    ];
    try {
      const value = await wc.executeJavaScriptInIsolatedWorld(101, [
        { code: '(' + readIcon.toString() + ')(' + JSON.stringify(src) + ')' },
      ]);
      if (
        current !== revision ||
        wc.isDestroyed() ||
        !/^data:image\/png;base64,[a-zA-Z0-9+/=]+$/.test(value) ||
        value.length > 24000
      )
        return;
      t.icon = value;
      if (
        !t.row.temp &&
        new URL(page).origin === new URL(t.row.url).origin &&
        t.row.icon !== value
      ) {
        t.row.icon = value;
        store.save();
      }
      notify();
    } catch {
      /* A page may have navigated away or disallowed image access. */
    }
  };
  wc.on('did-navigate', () => {
    revision++;
    t.icon = '';
    declared = [];
  });
  wc.on('did-finish-load', () => update(declared));
  wc.on('page-favicon-updated', (_, urls) => {
    declared = urls;
    update(urls);
  });
}
module.exports = { observe };
