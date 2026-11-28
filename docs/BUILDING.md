# Building and checks

Use Node.js 20+, Python 3.11+ and the checksum-pinned Go SDK prepared by
`tools/prepare_toolchain.py`. The application has no production npm dependencies.
Vendor archives are cached locally and their expected hashes are in device lock
files. Host builds never execute ARM vendor binaries.

```sh
python3 tools/prepare_toolchain.py --download
npm test
python3 tools/build.py --download
python3 tools/prepare_sources.py --download
```

The builder refuses to overwrite an existing release directory. Select a new
output for each candidate. A signed build takes an external private key and an
explicit public trust list. Keep that key outside source, cache exports and the
web root. Production keys and exact hardware evidence must be configured before
an installable release can be published.

`prepare_sources.py` collects matching Debian source and notices for the pinned
firewall packages. Keep corresponding sources with distributed binaries and verify
all transitive licensing requirements. The Tailscale upstream reference and Go
runtime notice are also retained. Hash pinning establishes content identity,
not current security maintenance.

## Formatting and comments

JavaScript uses Prettier 3.6.2 and the checked-in configuration. Python uses Ruff
0.15.15 formatting; Go uses the pinned SDK's gofmt. Install formatter tooling in
a development environment, never in the browser payload.

```sh
python3 tools/format_source.py --check
```

Function comments should explain purpose, assumptions and consequential behaviour.
Describe why a hardware/safety check exists, how interruption is handled and what
must remain unchanged. Avoid narrating individual assignments or recording a
conversation in source comments. Keep design and compatibility detail in the
maintainer documentation. Header notices must match each component's actual licence.

## Verification

Run tests for the changed modules first. Publication tests exercise path traversal,
symlink refusal, explicit inventories, private-text rejection and clean snapshot
history. Native fixture tests do not execute ARM programs and require their normal
fake-root sentinel. Test output is not hardware acceptance; see
HARDWARE-ACCEPTANCE.md for the physical release boundary.

## Local signed review bundle

`tools/package_review.py` exports the allowlisted source and site, builds a signed
candidate and collector, includes matching dependency sources, and creates ZIPs
and SHA256 inventories. Supply a separate review Ed25519 key and its public trust
JSON. It refuses promoted profiles or configured production keys. It never pushes,
deploys, accesses a reader or activates a production signer.

```sh
python3 tools/package_review.py --output cache/release-review \
  --vendor-cache cache --source-cache cache/sources \
  --review-key /secure/review.pem --review-trust /secure/review-public.json
```

Review candidates remain non-installable. Do not deploy their site ZIP as the
production installer. See [release review](RELEASE-REVIEW.md) for activation steps.

## Production package and Pages deployment

`tools/package_release.py stage` prepares a signed attended installation and its
acceptance template. Supply an external Ed25519 private key whose public key is in
both checked-in trust lists. Encrypted PEM keys use `KOBOLD_SIGNING_PASSPHRASE` from
a secret manager; never put the passphrase in source, commands or build logs.

Use the production signing key for staging and promotion. Test the staged site
on a Kobo using its signed bootstrap and collector archives. Keep the staged
output and fill its acceptance template after testing, including
`exactArtifactHardwareTested: true`. Keep the signing key ID and archive hashes
from the template.

Run `package_release.py promote` against that same staged output. Promotion signs
the acceptance metadata and copies the bootstrap, recovery and collector
archives byte for byte. A rebuild or a different signing key requires a new
hardware test. The Pages workflow checks the acceptance record and both tested
archive hashes again before deployment.

The manual `release-pages.yml` workflow downloads `KoBOLD-0.1.0-site.zip` from a
GitHub release, validates its supplied SHA256, refuses unsafe ZIP entries, and
verifies repository-trusted signatures and acceptance before deploying the same
static files. It does not rebuild or receive a private signing key.

Use `node tools/verify_site.mjs SITE --production` locally before release upload.
Keep an encrypted off-device backup of the signer and a recoverable copy of its
passphrase in an owner-controlled secret manager. Losing the key prevents signing
future updates trusted by installed readers.

## USB update release candidates

A USB update preview is an existing-installation continuation. Build it with
`tools/build_connection.py --managed-upgrade --preview-version v0.1.1-rc.1`
using authenticated predecessor release assets and the production signer. Verify
the resulting site with `tools/verify_site.mjs SITE --update-preview v0.1.1-rc.1`.
Upload the update site ZIP to the matching GitHub prerelease. Supply the accepted
installer and the update tag and checksum to the Pages workflow. The workflow
serves the candidate at `updates/v0.1.1-rc.1/`.

Record the signed update archive hash when testing. Stable USB update coverage
requires an in-place hardware test of that exact archive, including sync after
restart using the existing Tailscale registration.

Promote the saved candidate with `tools/package_release.py promote-update` and a
matching acceptance record. Verify the promoted site with
`tools/verify_site.mjs SITE --update-release v0.1.1`. Upload the stable update ZIP
and supply its tag and checksum to the Pages workflow. Promotion signs the stable
site metadata and copies the tested `connection.tgz` byte for byte.
