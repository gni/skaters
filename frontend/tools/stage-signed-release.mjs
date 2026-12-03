#!/usr/bin/env node
/** Explicit operator-controlled release staging; never executes downloaded code. */
import { createHash, randomBytes } from 'node:crypto';
import { constants, closeSync, copyFileSync, fsyncSync, lstatSync, mkdirSync, openSync, readSync, realpathSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

function requireCondition(condition, message) {
  if (!condition) throw new Error(message);
}
function syncDirectory(directory) {
  const fd = openSync(directory, constants.O_RDONLY | constants.O_DIRECTORY);
  try { fsyncSync(fd); } finally { closeSync(fd); }
}
function readBounded(path, maximum) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const data = Buffer.alloc(maximum + 1);
    let length = 0;
    while (length < data.length) {
      const count = readSync(fd, data, length, data.length - length, null);
      if (count === 0) break;
      length += count;
    }
    requireCondition(length > 0 && length <= maximum, 'Invalid metadata size');
    return data.subarray(0, length);
  } finally { closeSync(fd); }
}
function durableWrite(path, data) {
  const fd = openSync(path, 'wx', 0o600);
  try { writeFileSync(fd, data); fsyncSync(fd); } finally { closeSync(fd); }
}
function syncFile(path) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try { fsyncSync(fd); } finally { closeSync(fd); }
}
function sequence(value) {
  requireCondition(/^[1-9][0-9]{0,14}$/.test(String(value)) && Number.isSafeInteger(Number(value)), 'Invalid release sequence');
  return Number(value);
}
function main() {
  const [trustedKey, artifact, envelope, target, floorText, stateArgument] = process.argv.slice(2);
  requireCondition(process.platform === 'linux' || process.platform === 'darwin', 'Release staging requires a trusted POSIX operator host');
  requireCondition(process.argv.length === 8 && /^[a-z0-9][a-z0-9._-]{0,79}$/.test(target ?? ''), 'Usage: stage-signed-release.mjs TRUSTED_PUBLIC_KEY ARTIFACT MANIFEST TARGET TRUSTED_MINIMUM_SEQUENCE PRIVATE_STATE_DIRECTORY');
  const floor = sequence(floorText);
  const root = realpathSync(stateArgument);
  const info = lstatSync(root);
  requireCondition(info.isDirectory() && info.uid === process.getuid() && (info.mode & 0o077) === 0, 'State directory must be owned by the operator and private (0700)');
  const lock = join(root, `.${target}.lock`);
  mkdirSync(lock, { mode: 0o700 }); // Refuse concurrent operations or stale locks.
  let staging;
  let stateTemp;
  try {
    const statePath = join(root, `${target}.json`);
    let previous;
    try {
      previous = JSON.parse(readBounded(statePath, 4096).toString('utf8'));
      requireCondition(previous.target === target && /^[a-f0-9]{128}$/.test(previous.digest), 'Invalid trusted release state');
      sequence(previous.sequence);
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    const minimum = Math.max(floor, previous?.sequence ?? floor);
    const name = basename(artifact);
    requireCondition(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,199}$/.test(name) && name !== 'manifest.json', 'Invalid release artifact name');
    const nonce = randomBytes(16).toString('hex');
    staging = join(root, `.stage-${nonce}`);
    mkdirSync(staging, { mode: 0o700 });
    const stagedArtifact = join(staging, name);
    const stagedManifest = join(staging, 'manifest.json');
    copyFileSync(artifact, stagedArtifact, constants.COPYFILE_EXCL);
    syncFile(stagedArtifact);
    durableWrite(stagedManifest, readBounded(envelope, 16384));
    const verifier = fileURLToPath(new URL('./release-signature.mjs', import.meta.url));
    const result = spawnSync(process.execPath, [verifier, 'verify', trustedKey, stagedArtifact, stagedManifest, target, String(minimum)], { encoding: 'utf8' });
    requireCondition(result.status === 0, 'Release signature or artifact verification failed');
    const manifest = JSON.parse(readBounded(stagedManifest, 16384).toString('utf8')).manifest;
    const digest = createHash('sha512').update(JSON.stringify([manifest.target, manifest.sequence, manifest.name, manifest.bytes, manifest.sha512])).digest('hex');
    requireCondition(!previous || manifest.sequence > previous.sequence || digest === previous.digest, 'Conflicting artifact for an already accepted release sequence');
    // Persist the accepted floor before exposing the verified package. A crash
    // after this point can retry the identical signed release, but not a lower one.
    stateTemp = join(root, `.state-${nonce}`);
    durableWrite(stateTemp, JSON.stringify({ target, sequence: manifest.sequence, digest }) + '\n');
    renameSync(stateTemp, statePath);
    stateTemp = undefined;
    syncDirectory(root);
    syncDirectory(staging);
    const destination = join(root, `${target}-${manifest.sequence}-${nonce}`);
    renameSync(staging, destination);
    staging = undefined;
    syncDirectory(root);
    console.log(`Verified release staged: ${join(destination, name)}`);
  } finally {
    if (stateTemp) unlinkSync(stateTemp);
    if (staging) {
      for (const name of [basename(artifact), 'manifest.json']) {
        try { unlinkSync(join(staging, name)); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      }
      rmdirSync(staging);
    }
    rmdirSync(lock);
  }
}
try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
