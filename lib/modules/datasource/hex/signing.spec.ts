import { createHash, generateKeyPair, sign } from 'node:crypto';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import protobuf from 'protobufjs';
import upath from 'upath';
import { checkSignatureCount, verifyHexpmPackage } from './signing.ts';
import {
  type Key,
  KeyAlgorithm,
  KeyStatus,
  type Signature,
} from './v2/signed.ts';

const schema = await protobuf.load(
  upath.join(import.meta.dirname, 'v2/signed.proto'),
);
const now = Math.floor(Date.now() / 1000);

interface TestKey {
  key: Key;
  sign(resource: string, payload: Uint8Array): Signature;
}

async function makeKey(): Promise<TestKey> {
  const { privateKey, publicKey } = await promisify(generateKeyPair)('ec', {
    namedCurve: 'prime256v1',
  });
  const key: Key = {
    publicKey: publicKey.export({ format: 'der', type: 'spki' }),
    algorithm: KeyAlgorithm.KEY_ALGORITHM_ECDSA_P256_SHA256,
    status: KeyStatus.KEY_ACTIVE,
  };
  return {
    key,
    sign(resource: string, payload: Uint8Array) {
      return {
        keyId: createHash('sha256').update(key.publicKey).digest(),
        signature: sign(
          'sha256',
          Buffer.concat([Buffer.from(`hex-registry-${resource}\n`), payload]),
          privateKey,
        ),
      };
    },
  };
}

const root1 = await makeKey();
const root2 = await makeKey();
const intermediate = await makeKey();
const signing = await makeKey();
const roots = [root1.key, root2.key];
const payload = Buffer.from('package record');
const pkg = { payload, signatures: [signing.sign('package', payload)] };

async function signedList(
  type: string,
  resource: string,
  content: object,
  signers: TestKey[],
): Promise<Buffer> {
  const payload = schema.lookupType(type).encode(content).finish();
  const signatures = signers.map((key) => key.sign(resource, payload));
  return promisify(gzip)(
    schema.lookupType('SignedKeys').encode({ payload, signatures }).finish(),
  );
}

describe('modules/datasource/hex/signing', () => {
  it.each([
    ['active signing key', KeyStatus.KEY_ACTIVE, true],
    ['revoked signing key', KeyStatus.KEY_REVOKED, false],
  ] as const)('%s', async (_label, status, expected) => {
    const intermediateBody = await signedList(
      'IntermediateKeys',
      'intermediate-keys',
      {
        version: 3,
        expiresAt: now + 3600,
        intermediateKeys: [intermediate.key],
        rootKeys: roots.map((key) => ({
          ...key,
          status: KeyStatus.KEY_RETIRING,
        })),
      },
      [root1, root2],
    );
    const keys = {
      version: 1,
      expiresAt: now + 3600,
      signingKeys: [
        { ...signing.key, algorithm: KeyAlgorithm.KEY_ALGORITHM_UNSPECIFIED },
        { ...signing.key, status },
      ],
    };
    const signingBody = await signedList('SigningKeys', 'signing-keys', keys, [
      intermediate,
    ]);
    await expect(
      verifyHexpmPackage(pkg, '', intermediateBody, signingBody, roots),
    ).resolves.toBe(expected);
  });

  it('requires two distinct roots and a delegation to the signing list', async () => {
    const list = {
      version: 3,
      expiresAt: now + 3600,
      intermediateKeys: [intermediate.key],
    };
    const signingBody = await signedList(
      'SigningKeys',
      'signing-keys',
      { version: 1, expiresAt: now + 3600 },
      [root1],
    );
    for (const signers of [
      [root1, root1],
      [root1, root2],
    ]) {
      const body = await signedList(
        'IntermediateKeys',
        'intermediate-keys',
        list,
        signers,
      );
      await expect(
        verifyHexpmPackage(pkg, '', body, signingBody, roots),
      ).resolves.toBe(false);
    }
    const body = await signedList(
      'IntermediateKeys',
      'intermediate-keys',
      list,
      [root1, root2],
    );
    const expired = await signedList(
      'SigningKeys',
      'signing-keys',
      { version: 1, expiresAt: now - 1 },
      [intermediate],
    );
    await expect(
      verifyHexpmPackage(pkg, '', body, expired, roots),
    ).resolves.toBe(false);
  });

  it('bounds signature entries before decoding', () => {
    expect(() =>
      checkSignatureCount(
        Buffer.from(Array.from({ length: 17 }, () => [26, 0]).flat()),
        3,
      ),
    ).toThrow('too many signatures');
  });
});
