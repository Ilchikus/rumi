# Lenovo native deployment

Application source and pinned npm runtimes live in /srv/rumi. Editable workspaces
live in the separate shared /srv/rumi-spaces directory alongside other projects.
The rumi and ilchik users share the rumi-spaces group; authentication files remain
private to the Rumi service and outside workspaces.

| Workspace | Recovered origin | Port | Runtime |
| --- | --- | --- | --- |
| vs.ilchik.com | Latest Mac VSquad copy | 3012 | 0.1.20 (npm) |
| qs.ilchik.com | rumi-workspaces/qs | 3013 | 0.1.20 (npm) |
| my.ilchik.com | rumi-workspaces/my | 3011 | 0.1.20 (npm) |
| dev.rumi.md | rumi-new/docs | 3014 | 0.1.20 (npm) |
| clickout.ilchik.com | rumi-workspaces/ClickOut | 3010 | 0.1.20 (npm) |
| sandbox.rumi.md | Existing public sandbox | 3002 | 0.1.20 (npm) |

Password-protected instances retain their original auth state through --auth-state,
avoiding credential resets when workspace paths change. The public sandbox retains
its original no-login behavior. The old vsquad.ilchik.com and dev-docs.rumi.md
hostnames remain aliases.

Native systemd units supervise the workspaces, public website and existing
locally managed Cloudflare tunnel. Credentials live outside the repository in
/etc/cloudflared and /srv/rumi/private. The tunnel also retains the existing SERP
hostname, targeting its native web listener on 3740. Database and application
services are independent; no Docker or Compose is used.

All workspaces run the published npm package from /srv/rumi/runtime-0.1.20-npm. The runtime of each
instance is set by RUMI_CLI in /srv/rumi/private/<workspace>.env, and by ExecStart in
rumi-sandbox.service. Earlier runtimes stay in /srv/rumi for a rollback.
