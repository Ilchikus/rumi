# Lenovo native deployment

Application source and pinned npm runtimes live in /srv/rumi. Editable workspaces
live in the separate shared /srv/rumi-spaces directory alongside other projects.
The rumi and ilchik users share the rumi-spaces group; authentication files remain
private to the Rumi service and outside workspaces.

| Workspace | Recovered origin | Port | Runtime |
| --- | --- | --- | --- |
| vs.ilchik.com | Latest Mac VSquad copy | 3012 | 0.1.17 |
| qs.ilchik.com | rumi-workspaces/qs | 3013 | 0.1.17 |
| my.ilchik.com | rumi-workspaces/my | 3011 | 0.1.17 |
| dev.rumi.md | rumi-new/docs | 3014 | 0.1.20 |
| clickout.ilchik.com | rumi-workspaces/ClickOut | 3010 | 0.1.17 |
| sandbox.rumi.md | Existing public sandbox | 3002 | 0.1.17 |

Password-protected instances retain their original auth state through --auth-state,
avoiding credential resets when workspace paths change. The public sandbox retains
its original no-login behavior. The old vsquad.ilchik.com and dev-docs.rumi.md
hostnames remain aliases. No application release or new npm version is published.

Native systemd units supervise the workspaces, public website and existing
locally managed Cloudflare tunnel. Credentials live outside the repository in
/etc/cloudflared and /srv/rumi/private. The tunnel also retains the existing SERP
hostname, targeting its native web listener on 3740. Database and application
services are independent; no Docker or Compose is used.

The development npm version was not available from the public registry. Its
0.1.20 package was built from recovered source and installed from the local
verified tarball in /srv/rumi/backups. The clean-install package smoke passed.
