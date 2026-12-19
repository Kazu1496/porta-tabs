'use strict';
const {setTimeout: sleep} = require('node:timers/promises');

// Only the disposable localhost virtual authenticator uses this function.
// The renderer can report focus for a background tab under Playwright.
// Check the tab in the browser too, then recheck in the request's JS task.
async function inPage({origin, kind, options}) {
  if (location.origin !== origin || window.top !== window)
    throw Error('Virtual WebAuthn test document changed');
  if (document.visibilityState !== 'visible' || !document.hasFocus())
    return {lostFocus: true};
  try {
    const publicKey = kind === 'create'
      ? PublicKeyCredential.parseCreationOptionsFromJSON(options)
      : PublicKeyCredential.parseRequestOptionsFromJSON(options);
    const credential = await navigator.credentials[kind]({publicKey});
    return {response: credential.toJSON()};
  } catch (error) {
    // Cancellation, other NotAllowedErrors and timeouts must still fail.
    if (error.name === 'NotAllowedError' &&
        error.message === 'The operation is not allowed at this time because the page does not have focus.')
      return {lostFocus: true};
    throw error;
  }
}

async function focusedRequest(page, origin, kind, options, isActive, pause = sleep) {
  if (!/^http:\/\/localhost:\d+$/.test(origin) || !['create', 'get'].includes(kind))
    throw Error('Expected a localhost virtual WebAuthn request');
  for (const delay of [0, 250, 750, 1500]) {
    if (delay) await pause(delay);
    if (new URL(page.url()).origin !== origin)
      throw Error('Virtual WebAuthn tab changed origin');
    await page.bringToFront();
    if (isActive && !await isActive(page)) continue;
    // Generate fresh options each time. Never retry a verification failure.
    const result = await page.evaluate(inPage, {origin, kind, options: await options()});
    if (!result.lostFocus) return result.response;
  }
  throw Error('Virtual WebAuthn focus timeout (' + kind + '). ' +
    '試験用のブラウザを最小化せず、画面のロックを解除して再試験してください。');
}

module.exports = {focusedRequest};
