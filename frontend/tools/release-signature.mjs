#!/usr/bin/env node
/** Offline signing and independent verification of self-managed release artifacts. */
import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { createReadStream, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';

const SCHEMA = 'skaters-release-v1';
const ALGORITHM = 'ml-dsa-65';
const DOMAIN = Buffer.from('Skaters release manifest v1\0', 'utf8');
const MAX_MANIFEST_BYTES = 16384;
const SIGNATURE_BYTES = 3309;
const validName = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,199}$/;
const validTarget = /^[a-z0-9][a-z0-9._-]{0,79}$/;

function requireCondition(condition, message) {
  if (!condition) throw new Error(message);
}

function sequenceNumber(text) {
  requireCondition(/^[1-9][0-9]{0,14}$/.test(text), 'Invalid release sequence');
  const number = Number(text);
  requireCondition(Number.isSafeInteger(number), 'Invalid release sequence');
  return number;
}

function readSmall(path, limit = MAX_MANIFEST_BYTES) {
  const info = statSync(path);
  requireCondition(info.isFile() && info.size > 0 && info.size <= limit, 'Invalid metadata file');
  const data = readFileSync(path);
  requireCondition(data.length > 0 && data.length <= limit, 'Invalid metadata size');
  return data;
}

async function describeArtifact(path, target, sequence) {
  const name = basename(path);
  requireCondition(validName.test(name) && validTarget.test(target), 'Invalid artifact name or target');
  const before = statSync(path);
  requireCondition(before.isFile() && before.size > 0 && Number.isSafeInteger(before.size), 'Invalid artifact');
  const hash = createHash('sha512');
  let bytes = 0;
  for await (const chunk of createReadStream(path)) {
    bytes += chunk.length;
    hash.update(chunk);
  }
  const after = statSync(path);
  requireCondition(bytes === before.size && before.size === after.size && before.ino === after.ino && before.dev === after.dev && before.mtimeMs === after.mtimeMs && before.ctimeMs === after.ctimeMs, 'Artifact changed during verification');
  return { schema: SCHEMA, algorithm: ALGORITHM, sequence, target, name, bytes, sha512: hash.digest('hex') };
}

function signedBytes(manifest) {
  return Buffer.concat([DOMAIN, Buffer.from(JSON.stringify(manifest), 'utf8')]);
}

function validateManifest(manifest) {
  requireCondition(manifest && typeof manifest === 'object' && !Array.isArray(manifest), 'Invalid manifest');
  const keys = ['schema', 'algorithm', 'sequence', 'target', 'name', 'bytes', 'sha512'];
  requireCondition(Object.keys(manifest).length === keys.length && keys.every(key => Object.hasOwn(manifest, key)), 'Invalid manifest fields');
  requireCondition(manifest.schema === SCHEMA && manifest.algorithm === ALGORITHM, 'Unsupported release format');
  requireCondition(Number.isSafeInteger(manifest.sequence) && manifest.sequence > 0, 'Invalid release sequence');
  requireCondition(typeof manifest.target === 'string' && validTarget.test(manifest.target), 'Invalid release target');
  requireCondition(typeof manifest.name === 'string' && validName.test(manifest.name), 'Invalid artifact name');
  requireCondition(Number.isSafeInteger(manifest.bytes) && manifest.bytes > 0, 'Invalid artifact length');
  requireCondition(typeof manifest.sha512 === 'string' && /^[a-f0-9]{128}$/.test(manifest.sha512), 'Invalid artifact digest');
  return Object.fromEntries(keys.map(key => [key, manifest[key]]));
}

async function signArtifact(keyPath, passphrasePath, artifact, output, target, sequenceText) {
  const pem = readSmall(keyPath, 65536);
  requireCondition(pem.toString('ascii').startsWith('-----BEGIN ENCRYPTED PRIVATE KEY-----'), 'Use an encrypted offline PKCS#8 signing key');
  const passphrase = readSmall(passphrasePath, 4096);
  let key;
  try {
    let end = passphrase.length;
    if (passphrase[end - 1] === 10) end--;
    if (passphrase[end - 1] === 13) end--;
    requireCondition(end >= 32, 'Use an independently generated high-entropy signing-key passphrase');
    key = createPrivateKey({ key: pem, passphrase: passphrase.subarray(0, end) });
  } finally {
    passphrase.fill(0);
    pem.fill(0);
  }
  requireCondition(key.asymmetricKeyType === ALGORITHM, 'Signing key must be ML-DSA-65');
  const manifest = await describeArtifact(artifact, target, sequenceNumber(sequenceText));
  const signature = sign(null, signedBytes(manifest), key);
  requireCondition(signature.length === SIGNATURE_BYTES && verify(null, signedBytes(manifest), createPublicKey(key), signature), 'Signature self-verification failed');
  writeFileSync(output, JSON.stringify({ manifest, signature: signature.toString('base64') }) + '\n', { flag: 'wx', mode: 0o644 });
  console.log('Release manifest signed with ML-DSA-65.');
}

async function verifyArtifact(keyPath, artifact, envelopePath, target, minimumSequence) {
  const key = createPublicKey(readSmall(keyPath, 65536));
  requireCondition(key.asymmetricKeyType === ALGORITHM, 'Trusted key must be ML-DSA-65');
  const envelope = JSON.parse(readSmall(envelopePath).toString('utf8'));
  requireCondition(envelope && typeof envelope === 'object' && Object.keys(envelope).length === 2 && Object.hasOwn(envelope, 'manifest') && Object.hasOwn(envelope, 'signature'), 'Invalid signed envelope');
  const manifest = validateManifest(envelope.manifest);
  requireCondition(typeof envelope.signature === 'string' && envelope.signature.length === 4412, 'Invalid signature encoding');
  const signature = Buffer.from(envelope.signature, 'base64');
  requireCondition(signature.length === SIGNATURE_BYTES && signature.toString('base64') === envelope.signature, 'Invalid signature encoding');
  requireCondition(verify(null, signedBytes(manifest), key, signature), 'Release signature verification failed');
  requireCondition(manifest.target === target && manifest.sequence >= sequenceNumber(minimumSequence), 'Wrong target or prohibited release rollback');
  const actual = await describeArtifact(artifact, target, manifest.sequence);
  requireCondition(JSON.stringify(actual) === JSON.stringify(manifest), 'Artifact does not match signed manifest');
  console.log(`Verified ML-DSA-65 release ${manifest.sequence} for ${manifest.target}.`);
}

async function main() {
  const [operation, ...args] = process.argv.slice(2);
  if (operation === 'sign' && args.length === 6) return signArtifact(...args);
  if (operation === 'verify' && args.length === 5) return verifyArtifact(...args);
  throw new Error('Usage: release-signature.mjs sign PRIVATE_KEY PASSPHRASE_FILE ARTIFACT MANIFEST TARGET SEQUENCE\n       release-signature.mjs verify TRUSTED_PUBLIC_KEY ARTIFACT MANIFEST TARGET MINIMUM_SEQUENCE');
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
