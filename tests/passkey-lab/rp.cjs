// One ephemeral relying party per test. No accounts, credentials or challenges on disk.
const { randomBytes } = require('node:crypto');
const {
  generateRegistrationOptions,
  generateAuthenticationOptions,
  verifyRegistrationResponse,
  verifyAuthenticationResponse,
} = require('@simplewebauthn/server');

const rpID = 'localhost';
const timeout = 120000;

function providerHint(aaguid) {
  if (aaguid === 'bada5566-a7aa-401f-bd96-45619a55120d') return '1Password';
  if (!aaguid || aaguid === '00000000-0000-0000-0000-000000000000') return 'unknown';
  return 'other';
}

function relyingParty(origin) {
  if (new URL(origin).hostname !== rpID) throw Error('Expected localhost');
  const account = 'Porta-Test-' + randomBytes(5).toString('hex');
  let credential, hint, pending, user;
  function consume(kind) {
    const request = pending;
    pending = undefined;
    if (request?.kind !== kind || request.expires < Date.now())
      throw Error('Challenge unavailable');
    return {
      expectedChallenge: request.challenge,
      expectedOrigin: origin,
      expectedRPID: rpID,
      requireUserVerification: true,
    };
  }
  return {
    get account() {
      return account;
    },
    get registered() {
      return !!credential;
    },
    async registration() {
      if (credential) throw Error('Already registered');
      const options = await generateRegistrationOptions({
        rpName: 'Porta Test',
        rpID,
        userName: account,
        timeout,
        authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
        supportedAlgorithmIDs: [-7, -257],
        attestationType: 'none',
      });
      user = options.user.id;
      pending = { kind: 'create', challenge: options.challenge, expires: Date.now() + timeout };
      return options;
    },
    async register(response) {
      const result = await verifyRegistrationResponse({ ...consume('create'), response });
      if (!result.verified || !result.registrationInfo?.userVerified)
        throw Error('Registration failed');
      credential = result.registrationInfo.credential;
      hint = providerHint(result.registrationInfo.aaguid);
      return { registered: true, hint };
    },
    async authentication() {
      if (!credential) throw Error('Register first');
      const options = await generateAuthenticationOptions({
        rpID,
        timeout,
        userVerification: 'required',
        allowCredentials: [{ id: credential.id }],
      });
      pending = { kind: 'get', challenge: options.challenge, expires: Date.now() + timeout };
      return options;
    },
    async authenticate(response) {
      const checks = consume('get');
      if (
        credential.id !== response.id ||
        (response.response.userHandle && response.response.userHandle !== user)
      ) {
        throw Error('Unexpected test account');
      }
      const result = await verifyAuthenticationResponse({ ...checks, response, credential });
      if (!result.verified || !result.authenticationInfo.userVerified)
        throw Error('Invalid assertion');
      credential.counter = result.authenticationInfo.newCounter;
      return { verified: true, hint };
    },
  };
}
module.exports = { relyingParty, providerHint };
