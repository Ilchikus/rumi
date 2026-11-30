---
status: doing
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

- [ ] Canonical Markdown/assets and credential hash preservation.
- [ ] Native CLI and service startup for each workspace.
- [ ] Protected API rejects unauthenticated workspace access.
- [ ] HTTPS public route and browser page checks.
- [ ] All source disk-image sizes/mtimes unchanged and read-only views removed.

## Out Of Scope

Application features, a new npm release, authentication changes, and automatic
Git synchronization between the shared documents and application source.

## Done When

The requested domain workspaces are reachable through their existing access
boundary, services start at boot, and migration verification is saved privately.
