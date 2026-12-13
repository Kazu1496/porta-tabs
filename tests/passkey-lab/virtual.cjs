const assert = require('node:assert/strict');
const { relyingParty } = require('./rp.cjs');

// Verify the signature outside the page. An installed extension or a credential
// ID match alone must never be counted as an authenticated 1Password session.
async function virtualPasskey(page) {
  const rp = relyingParty(new URL(page.url()).origin);
  const debug = await page.context().newCDPSession(page);
  try {
    await debug.send('WebAuthn.enable');
    const { authenticatorId } = await debug.send('WebAuthn.addVirtualAuthenticator', {
      options: {
        protocol: 'ctap2',
        transport: 'internal',
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: true,
        automaticPresenceSimulation: true,
      },
    });
    const created = await page.evaluate(
      async (options) => {
        const publicKey = PublicKeyCredential.parseCreationOptionsFromJSON(options);
        return (await navigator.credentials.create({ publicKey })).toJSON();
      },
      await rp.registration(),
    );
    const registration = await rp.register(created);
    assert.notEqual(registration.hint, '1Password');
    const assertion = async () =>
      page.evaluate(
        async (options) => {
          const publicKey = PublicKeyCredential.parseRequestOptionsFromJSON(options);
          return (await navigator.credentials.get({ publicKey })).toJSON();
        },
        await rp.authentication(),
      );
    const tampered = await assertion();
    const bytes = Buffer.from(tampered.response.signature, 'base64url');
    bytes[bytes.length - 1] ^= 1;
    tampered.response.signature = bytes.toString('base64url');
    await assert.rejects(rp.authenticate(tampered));
    const valid = await assertion();
    assert.equal((await rp.authenticate(valid)).verified, true);
    await assert.rejects(rp.authenticate(valid), /Challenge unavailable/);
    await debug.send('WebAuthn.removeVirtualAuthenticator', { authenticatorId });
    console.log(
      'PASS virtual CTAP2 only: user verification, signature, tamper and replay checks. 1Password authentication NOT tested.',
    );
  } finally {
    await debug.detach();
  }
}
module.exports = { virtualPasskey };
