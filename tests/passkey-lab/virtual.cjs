const assert = require('node:assert/strict');
const { relyingParty } = require('./rp.cjs');

// CDP virtual devices belong to one target. Model a sync between two fresh
// devices using only this test's newly generated localhost registration.
// No provider, user profile or manual test ever loads this module.
async function withVirtualPasskey(a, exercise) {
  const origin = new URL(a.url()).origin;
  assert.match(origin, /^http:\/\/localhost:\d+$/);
  const sessions = [];
  async function device(page) {
    assert.equal(new URL(page.url()).origin, origin);
    const debug = await page.context().newCDPSession(page);
    sessions.push(debug);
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
    return { debug, authenticatorId };
  }
  try {
    const source = await device(a);
    let created;
    source.debug.on('WebAuthn.credentialAdded', ({ authenticatorId, credential }) => {
      if (authenticatorId === source.authenticatorId && credential.rpId === 'localhost')
        created = credential;
    });
    await exercise(async (b) => {
      assert.ok(a !== b && new URL(a.url()).origin === origin);
      assert.ok(created?.isResidentCredential, 'Expected a new resident test passkey on A');
      const destination = await device(b);
      await destination.debug.send('WebAuthn.addCredential', {
        authenticatorId: destination.authenticatorId,
        credential: created,
      });
      created = undefined;
    });
  } finally {
    await Promise.all(sessions.map((session) => session.detach()));
  }
}

// Verify the signature outside the page. An installed extension or a credential
// ID match alone must never be counted as an authenticated 1Password session.
async function virtualPasskey(page, other = page) {
  const rp = relyingParty(new URL(page.url()).origin);
  await withVirtualPasskey(page, async (syncTo) => {
    const created = await page.evaluate(
      async (options) => {
        const publicKey = PublicKeyCredential.parseCreationOptionsFromJSON(options);
        return (await navigator.credentials.create({ publicKey })).toJSON();
      },
      await rp.registration(),
    );
    const registration = await rp.register(created);
    assert.notEqual(registration.hint, '1Password');
    if (other !== page) {
      await syncTo(other);
      await other.bringToFront();
    }
    const assertion = async () =>
      other.evaluate(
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
    console.log(
      'PASS virtual CTAP2',
      other === page ? 'same tab' : 'simulated sync across tabs',
      'user verification, signature, tamper and replay checks. 1Password authentication NOT tested.',
    );
  });
}
module.exports = { virtualPasskey, withVirtualPasskey };
