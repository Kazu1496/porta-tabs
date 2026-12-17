// Injected in the disposable native test profile only.
(() => {
  const channel = new BroadcastChannel('frame-test-' + new URLSearchParams(location.search).get('window'));
  channel.onmessage = event => {
    const {serial, add, expected} = event.data;
    const ids = [...document.querySelectorAll('.tab')].map(el => Number(el.dataset.tabId));
    const active = Number(document.querySelector('.tab.active')?.dataset.tabId);
    const match = active === expected && innerWidth > 100 && innerHeight === 36 &&
      document.querySelector('#grip').getBoundingClientRect().right === innerWidth &&
      !document.querySelector('#add').disabled;
    if (add && match) document.querySelector('#add').click();
    channel.postMessage({serial, ids, match});
  };
})();
