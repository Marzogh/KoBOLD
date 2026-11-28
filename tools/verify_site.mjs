// Validate immutable site assets against repository trust before deployment.
import { readFileSync, readdirSync, lstatSync } from 'node:fs';
import { resolve, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, verify } from 'node:crypto';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const site = resolve(process.argv[2] ?? '');
const production = process.argv.includes('--production');
const hash = (b) => createHash('sha256').update(b).digest('hex');
function safe(name) {
  if (
    !name ||
    name.startsWith('/') ||
    name.includes('\\') ||
    name.split('/').some((x) => !x || x === '.' || x === '..')
  )
    throw Error('Unsafe site path');
  return resolve(site, name);
}
const bytes = (name) => readFileSync(safe(name));
const json = (name) => JSON.parse(bytes(name));
function signedValue(envelope, keys) {
  const publicKey = Buffer.from(keys[envelope.keyId] ?? '', 'base64');
  const payload = Buffer.from(envelope.payload, 'base64');
  if (
    publicKey.length !== 32 ||
    !verify(
      null,
      payload,
      {
        key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), publicKey]),
        type: 'spki',
        format: 'der',
      },
      Buffer.from(envelope.signature, 'base64'),
    )
  )
    throw Error('Untrusted signed site data');
  return payload;
}
function authenticated(folder, role) {
  const trusted = readFileSync(resolve(root, 'web/trust/' + role + '-keys.json'));
  const envelope = json(folder + '/manifest.signed.json');
  const payload = signedValue(envelope, JSON.parse(trusted));
  if (!payload.equals(bytes(folder + '/manifest.json')))
    throw Error('Manifest bytes differ');
  if (!bytes('trust/' + role + '-keys.json').equals(trusted))
    throw Error('Site trust differs from repository');
  return { manifest: JSON.parse(payload), keyId: envelope.keyId };
}
function checked(folder, item) {
  if (!/^[a-f0-9]{64}$/.test(item.sha256)) throw Error('Invalid asset checksum');
  const data = bytes(folder + '/' + item.url);
  if (data.length !== item.size || hash(data) !== item.sha256)
    throw Error('Asset checksum failed');
}
const inventory = json('PUBLICATION.json');
const names = new Set(Object.keys(inventory.files));
for (const [name, item] of Object.entries(inventory.files)) {
  const data = bytes(name);
  if (hash(data) !== item.sha256 || data.length !== item.bytes)
    throw Error('Site inventory mismatch');
}
function walk(dir) {
  for (const item of readdirSync(dir)) {
    const path = resolve(dir, item),
      stat = lstatSync(path);
    if (stat.isSymbolicLink()) throw Error('Site symlink');
    if (stat.isDirectory()) walk(path);
    else {
      const n = relative(site, path).replaceAll('\\', '/');
      if (n !== 'PUBLICATION.json' && !names.has(n)) throw Error('Unlisted site file');
    }
  }
}
walk(site);
const { manifest: release, keyId: releaseKey } = authenticated(
  'releases/0.1.0',
  'release',
);
const { manifest: collection, keyId: collectionKey } = authenticated(
  'collection',
  'collection',
);
for (const item of [...release.files, ...Object.values(release.updates)])
  checked('releases/0.1.0', item);
checked('collection', collection.archive);
const sources = json('releases/0.1.0/sources/sources.lock.json');
for (const item of sources.files)
  if (hash(bytes('releases/0.1.0/sources/' + item.filename)) !== item.sha256)
    throw Error('Source checksum failed');
if (
  release.preflight?.collection?.id !== collection.id ||
  release.preflight.collection.descriptorSha256 !== collection.descriptorSha256
)
  throw Error('Collector binding failed');
const previewArg = process.argv.indexOf('--update-preview');
const stableUpdateArg = process.argv.indexOf('--update-release');
if (previewArg !== -1 || stableUpdateArg !== -1) {
  const stable = stableUpdateArg !== -1;
  const tag = process.argv[(stable ? stableUpdateArg : previewArg) + 1];
  const stableVersion = /^v[0-9]+[.][0-9]+[.][0-9]+$/;
  const previewVersion = /^v[0-9]+[.][0-9]+[.][0-9]+-rc[.][1-9][0-9]*$/;
  const c = release.continuation;
  const folder = 'releases/0.1.0';
  if (
    production ||
    (stable && previewArg !== -1) ||
    !(stable ? stableVersion : previewVersion).test(tag ?? '') ||
    (stable ? release.distributionVersion : release.previewVersion) !== tag ||
    (stable ? 'previewVersion' in release : 'distributionVersion' in release) ||
    release.channel !== 'connection-trial' ||
    release.namespace !== 'kobold' ||
    c?.purpose !== 'upgrade-managed-install' ||
    c.archive?.url !== 'connection.tgz' ||
    !['tested', 'connection-trial'].includes(c.previous?.channel) ||
    c.previous.continuation ||
    c.ownerRecovery ||
    c.retry ||
    names.has(folder + '/acceptance.json') ||
    names.has(folder + '/update-acceptance.json') !== stable
  )
    throw Error('Invalid public USB update distribution');
  checked(folder, c.archive);
  const authPath = folder + '/connection-authorization.json';
  const envelope = json(authPath);
  const a = JSON.parse(signedValue(envelope, json('trust/release-keys.json')));
  const fields = [
    'purpose',
    'id',
    'previousDescriptor',
    'nextDescriptor',
    'oldFiles',
    'newFiles',
    'bridgeFiles',
  ];
  if (
    Object.keys(a).length !== fields.length ||
    fields.some((key) => !Object.hasOwn(a, key)) ||
    envelope.keyId !== releaseKey ||
    hash(bytes(authPath)) !== c.authorizationSha256 ||
    a.purpose !== c.purpose ||
    a.id !== c.id ||
    a.previousDescriptor !== c.previous.installationDescriptorSha256 ||
    a.nextDescriptor !== release.installationDescriptorSha256
  )
    throw Error('Public USB update authorization does not match');
  if (stable) {
    const evidencePath = folder + '/update-acceptance.json';
    const evidence = json(evidencePath);
    if (
      release.updateAcceptanceSha256 !== hash(bytes(evidencePath)) ||
      evidence.schema !== 1 ||
      evidence.releaseTag !== tag ||
      !previewVersion.test(evidence.testedTag ?? '') ||
      !evidence.testedTag.startsWith(tag + '-rc.') ||
      evidence.exactArtifactHardwareTested !== true ||
      evidence.signingKeyId !== releaseKey ||
      evidence.archiveSha256 !== c.archive.sha256 ||
      evidence.profileId !== release.profile.id ||
      !/^\d{4}-\d{2}-\d{2}$/.test(evidence.date ?? '') ||
      !Number.isSafeInteger(evidence.verifiedInstallations) ||
      evidence.verifiedInstallations < 1 ||
      !Number.isSafeInteger(evidence.verifiedSyncs) ||
      evidence.verifiedSyncs < 1 ||
      evidence.verifiedSyncs > evidence.verifiedInstallations
    )
      throw Error('Stable USB update requires exact archive hardware acceptance');
  }
}
if (production) {
  const evidence = json('releases/0.1.0/acceptance.json');
  const releaseKeys = json('trust/release-keys.json');
  const collectionKeys = json('trust/collection-keys.json');
  if (
    releaseKey !== collectionKey ||
    releaseKeys[releaseKey] !== collectionKeys[collectionKey] ||
    release.channel !== 'tested' ||
    release.namespace !== 'kobold' ||
    release.profile.bootstrapAccepted !== true ||
    collection.hardwareAccepted !== true ||
    evidence.schema !== 1 ||
    evidence.exactArtifactHardwareTested !== true ||
    evidence.signingKeyId !== releaseKey ||
    !['date', 'browser', 'hostOS'].every(
      (key) => typeof evidence[key] === 'string' && evidence[key].trim(),
    ) ||
    evidence.profileId !== release.profile.id ||
    evidence.archiveSha256 !== release.updates['bootstrap.tgz'].sha256 ||
    evidence.collectionSha256 !== collection.archive.sha256 ||
    release.profile.bootstrapEvidence?.archiveSha256 !== evidence.archiveSha256 ||
    release.profile.bootstrapEvidence?.recordSha256 !==
      hash(bytes('releases/0.1.0/acceptance.json'))
  )
    throw Error('Production acceptance is incomplete');
  for (const k of [
    'usbBackup',
    'systemBackup',
    'libraryExclusion',
    'installation',
    'enrolment',
    'sync',
    'automaticStartup',
    'rebootSync',
    'otherInternetSync',
  ])
    if (evidence.checks?.[k] !== true) throw Error('Hardware check missing');
  if (
    bytes('index.html').toString().includes('name="kobold-site-mode" content="preview"')
  )
    throw Error('Preview cannot be released');
}
console.log(
  JSON.stringify({
    channel: release.channel,
    files: names.size,
    production,
    bootstrap: release.updates['bootstrap.tgz'].sha256,
  }),
);
