// Test-only profile. No CDP, injected extensions, automation or browser logs.
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { start } = require('../passkey-lab/serve.cjs');

async function main(binary, profile) {
  if (!binary || !profile) throw Error('Expected Chromium and a dedicated profile path');
  const { server, origin } = await start({ paired: true });
  const stop = () => {
    server.close();
    server.closeAllConnections();
  };
  const timer = setTimeout(stop, 900000);
  try {
    console.log('テスト専用です。公式拡張を設定し、A で登録 → B で認証 → A の Cookie を確認します。');
    console.log('サーバーは 15 分で停止します。終了時は検証用 Chromium を閉じてください。');
    const browser = spawn(
      binary,
      [
        '--user-data-dir=' + profile,
        '--no-first-run',
        '--no-default-browser-check',
        '--porta-lab-port=' + server.address().port,
        origin + '/a',
        origin + '/b',
      ],
      { stdio: 'ignore' },
    );
    const [code] = await once(browser, 'exit');
    if (code !== 0) throw Error('検証版を起動できません。WSLg とサンドボックスを確認してください。');
  } finally {
    clearTimeout(timer);
    stop();
  }
}

main(...process.argv.slice(2)).catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
