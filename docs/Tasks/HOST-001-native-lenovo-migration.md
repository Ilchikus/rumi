---
status: done
type: docs
milestone: later
owner_layer: docs
coverage: [api, cli, ui-smoke, docs]
created: "2026-11-30"
updated: "2026-11-30"
---
# Native Lenovo migration with external workspaces

## Goal

Recover the application and all workspace roots referenced by the existing Rumi
tunnel. Place code/runtime in /srv/rumi and documents in /srv/rumi-spaces, using
native services and retaining password authentication and canonical file bytes.

## Scope

Use the latest live Mac VSquad documents; recover other workspaces and credentials
from the NVMe image through read-only, no-journal-replay views. Rename the requested
roots/hostnames to vs.ilchik.com and dev.rumi.md, retaining former hostname aliases.
Preserve the additionally discovered ClickOut, public website and sandbox routes.
Keep the deployed 0.1.17 runtime and 0.1.20 development documentation runtime pinned.

## Test Coverage

- [x] Canonical Markdown/assets and credential hash preservation.
- [x] Native CLI and service startup for each workspace.
- [x] Protected API rejects unauthenticated workspace access.
- [x] HTTPS public route and browser page checks.
- [x] All source disk-image sizes/mtimes unchanged and read-only views removed.

## Out Of Scope

Application features, a new npm release, authentication changes, and automatic
Git synchronization between the shared documents and application source.

## Done When

The requested domain workspaces are reachable through their existing access
boundary, services start at boot, and migration verification is saved privately.

## Verification

Six workspace roots are deployed in /srv/rumi-spaces. Existing canonical files
and assets match their source hashes; the latest Mac VSquad snapshot contains
67 files. Five protected instances retain their original password-hash/user
state and reject anonymous workspace API requests. The existing public sandbox
retains its deliberate no-login mode.

The 0.1.20 development runtime was built and packed from the recovered release
source, then passed the native clean-install package smoke test. No npm release
was published. Other workspaces retain the installed 0.1.17 package.

The recovered Cloudflare tunnel is healthy with four edge connections. New
proxied CNAMEs route vs.ilchik.com and dev.rumi.md; old hostnames remain aliases.
Browser verification rendered password sign-in on both new hostnames. Public
website/sandbox and the existing SERP login are reachable. The SERP route targets
its direct native web listener to preserve the HTTPS forwarding information.

Services are enabled at boot. The retired Mac Rumi launch agent is stopped and
disabled, with its source copy retained for rollback. Native setup is documented
in deploy/native/README.md. Workspace data and auth/tunnel credentials remain
outside the repository.
