import { createHash, createPublicKey, verify } from 'node:crypto';
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import protobuf from 'protobufjs/minimal.js';
import { logger } from '../../../logger/index.ts';
import { regEx } from '../../../util/regex.ts';
import {
  IntermediateKeys,
  type Key,
  KeyAlgorithm,
  KeyStatus,
  type Signature,
  SignedKeys,
  SigningKeys,
} from './v2/signed.ts';

const gunzipAsync = promisify(gunzip);
// https://hex.pm/docs/public-keys — two distinct root keys must sign.
const roots: Key[] = [
  'MHYwEAYHKoZIzj0CAQYFK4EEACIDYgAEnlCjUIrDO5cr8pFCWnWKpCRZisCheOTnt62BsIIsE5TOoP9jcwJ1wmGOEaXN28gbhamkBoItm0APbxkRbcdgTxZdtbFkvOAF/vq9dmxjPja7cz64AVjQn0dXuObgIMLi',
  'MHYwEAYHKoZIzj0CAQYFK4EEACIDYgAE4dKUMP5hteBmf4XrZi8ELqDiLkO38ww5UOPoig+LvpHBXnDgVG7fOMWmgP7FFJaV7dOxCYdEGrVRhZYybVpZCfhUzpfIcJPscZ1e9DG67fltCDpSzUU1PPx5+5bI9cf3',
  'MHYwEAYHKoZIzj0CAQYFK4EEACIDYgAE+J4+nS1KQoGW2+Y7/ZaHpqbKPAfHZNp2FXg7GTEzrvGgP7eo0NM9MEv5yxD2IsAPw9Rtz+URpS2GZcXMg6ETIr01MfZkTX4jCbRfoN0A1dYcYoroPyj4rIi/PV2+2HxW',
].map((der) => ({
  publicKey: Buffer.from(der, 'base64'),
  algorithm: KeyAlgorithm.KEY_ALGORITHM_ECDSA_P384_SHA384,
}));
const curves = {
  [KeyAlgorithm.KEY_ALGORITHM_ECDSA_P256_SHA256]: {
    prefix: '3059301306072a8648ce3d020106082a8648ce3d03010703420004',
    coordinates: 64,
    digest: 'sha256',
  },
  [KeyAlgorithm.KEY_ALGORITHM_ECDSA_P384_SHA384]: {
    prefix: '3076301006072a8648ce3d020106052b8104002203620004',
    coordinates: 96,
    digest: 'sha384',
  },
};

function hash(bytes: Uint8Array): Buffer {
  return createHash('sha256').update(bytes).digest();
}

function curve(key: Key): (typeof curves)[keyof typeof curves] | undefined {
  if (
    key.algorithm === KeyAlgorithm.KEY_ALGORITHM_ECDSA_P256_SHA256 ||
    key.algorithm === KeyAlgorithm.KEY_ALGORITHM_ECDSA_P384_SHA384
  ) {
    return curves[key.algorithm];
  }
  return undefined;
}

function validEncoding(key: Key): boolean {
  const algorithm = curve(key);
  const der = Buffer.from(key.publicKey);
  return (
    !!algorithm &&
    der.length === algorithm.prefix.length / 2 + algorithm.coordinates &&
    der.toString('hex', 0, algorithm.prefix.length / 2) === algorithm.prefix
  );
}

// Bound repeated signatures before the protobuf decoder allocates entries.
export function checkSignatureCount(bytes: Uint8Array, field: number): void {
  const reader = protobuf.Reader.create(bytes);
  let count = 0;
  while (reader.pos < reader.len) {
    const tag = reader.uint32();
    if (tag === field * 8 + 2 && ++count > 16) {
      throw new Error('hex: too many signatures');
    }
    reader.skipType(tag & 7);
  }
}

function verifiedBy(
  keys: Key[],
  entries: Signature[],
  resource: string,
  payload: Uint8Array,
): Set<string> {
  const verified = new Set<string>();
  const message = Buffer.concat([
    Buffer.from(`hex-registry-${resource}\n`),
    payload,
  ]);
  for (const key of keys) {
    const algorithm = curve(key);
    if (!algorithm || !validEncoding(key)) {
      continue;
    }
    const id = hash(key.publicKey);
    for (const entry of entries) {
      if (!id.equals(entry.keyId)) {
        continue;
      }
      try {
        const publicKey = createPublicKey({
          format: 'der',
          type: 'spki',
          key: Buffer.from(key.publicKey),
        });
        if (verify(algorithm.digest, message, publicKey, entry.signature)) {
          verified.add(id.toString('base64'));
        }
      } catch {
        // An invalid entry doesn't invalidate other signatures.
      }
    }
  }
  return verified;
}

function active(keys: Key[]): Key[] {
  return keys.filter((key) => key.status === KeyStatus.KEY_ACTIVE);
}

function current(expires: number, days: number, now: number): boolean {
  return expires > now && expires <= now + days * 86400;
}

async function decodeList(body: Uint8Array): Promise<SignedKeys> {
  const bytes = await gunzipAsync(body, { maxOutputLength: 65536 });
  checkSignatureCount(bytes, 2);
  return SignedKeys.decode(bytes);
}

function checkFreshness(
  keys: Key[],
  header: string,
  payload: Uint8Array,
  now: number,
): boolean {
  const entries = header.split(',');
  if (entries.length > 16) {
    return false;
  }
  const digest = hash(payload);
  return entries.some((entry) => {
    const params = new Map<string, string>();
    for (const param of entry.split(';')) {
      const equals = param.indexOf('=');
      const name = param.slice(0, equals).trim();
      if (!['expires', 'key', 'sig'].includes(name)) {
        continue;
      }
      if (equals < 0 || params.has(name)) {
        return false;
      }
      params.set(name, param.slice(equals + 1).trim());
    }
    const seconds = params.get('expires') ?? '';
    const expires = parseInt(seconds, 10);
    const keyId = params.get('key') ?? '';
    const sig = params.get('sig') ?? '';
    const signature = Buffer.from(sig, 'base64');
    if (
      !regEx(/^\d+$/).test(seconds) ||
      !current(expires, 60, now) ||
      !regEx(/^[a-f0-9]{64}$/).test(keyId) ||
      !sig ||
      signature.toString('base64') !== sig
    ) {
      return false;
    }
    const timestamp = Buffer.alloc(8);
    timestamp.writeBigUInt64BE(BigInt(expires));
    return (
      verifiedBy(
        active(keys),
        [{ keyId: Buffer.from(keyId, 'hex'), signature }],
        'freshness',
        Buffer.concat([timestamp, digest]),
      ).size > 0
    );
  });
}

export async function verifyHexpmPackage(
  signed: SignedKeys,
  freshness: string,
  intermediateBody: Uint8Array,
  signingBody: Uint8Array,
  rootKeys: Key[] = roots,
): Promise<boolean> {
  const now = Math.floor(Date.now() / 1000);
  const intermediate = await decodeList(intermediateBody);
  const list = IntermediateKeys.decode(intermediate.payload);
  const trusted = rootKeys.filter((key) =>
    list.rootKeys.every(
      (other) =>
        !Buffer.from(other.publicKey).equals(key.publicKey) ||
        other.status === KeyStatus.KEY_ACTIVE ||
        other.status === KeyStatus.KEY_RETIRING,
    ),
  );
  const invalidRoot = list.rootKeys.some(
    (key) => curve(key) && !validEncoding(key),
  );
  if (
    invalidRoot ||
    verifiedBy(
      trusted,
      intermediate.signatures,
      'intermediate-keys',
      intermediate.payload,
    ).size < 2 ||
    list.version < 3 ||
    !current(list.expiresAt, 400, now)
  ) {
    return false;
  }
  if (
    !active(list.rootKeys).some((entry) =>
      trusted.some((key) => Buffer.from(key.publicKey).equals(entry.publicKey)),
    )
  ) {
    logger.warn('hex: trusted root keys are retiring; update Renovate');
  }
  const signing = await decodeList(signingBody);
  if (
    !verifiedBy(
      active(list.intermediateKeys),
      signing.signatures,
      'signing-keys',
      signing.payload,
    ).size
  ) {
    return false;
  }
  const keys = SigningKeys.decode(signing.payload);
  if (
    !current(keys.expiresAt, 60, now) ||
    keys.version < (list.minSigningKeysVersion ?? 0)
  ) {
    return false;
  }
  const signedPackage =
    verifiedBy(
      active(keys.signingKeys),
      signed.signatures,
      'package',
      signed.payload,
    ).size > 0;
  const fresh =
    !keys.freshnessKeys.length ||
    checkFreshness(keys.freshnessKeys, freshness, signed.payload, now);
  return signedPackage && fresh;
}
