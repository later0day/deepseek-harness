# Agent Note: CI failover runbook — hosted pools → in-house pool

Status: implemented

English | [中文](2026-07-26-ci-failover-runbook.zh.md)

## Problem

The required Linux workers and [native Windows jobs in CI](../../../../.github/workflows/ci.yml) use hosted enterprise pools. If a pool stops accepting jobs, queued checks can block every pull request, including a proposed recovery change. Operators need two independent repository-variable switches: `DSH_CI_FAILOVER_LINUX` for the Linux workers, Node compatibility jobs and aggregate verdict, and `DSH_CI_FAILOVER_WINDOWS` for native Windows workers. Benchmarks and Python jobs retain their configured standard hosted runners, so a broader GitHub-hosted capacity failure can still block the aggregate verdict.

## Decision

The [CI runner expressions](../../../../.github/workflows/ci.yml) select Linux workers, the `node-compat` matrix and `all-checks-passed` through `DSH_CI_FAILOVER_LINUX`; native Windows workers use `DSH_CI_FAILOVER_WINDOWS`. Each switch leaves the other platform unchanged. `selfhosted` selects the applicable in-house pool with the workflow's trust predicates and Dependabot fallback; `blacksmith` selects the configured Blacksmith runner; other values retain the configured hosted runner. The workflow owns the current job list and runner sizes. A repository writer can change either variable while required checks are red.

[CI standby](../../../../.github/workflows/ci-standby.yml) runs on master at 07:00 and 19:00 UTC, independently of [CI master](../../../../.github/workflows/ci-master.yml). It runs two unsharded aggregates, `check:ci:linux-primary` and `check:ci:windows-complete`, not the full set of pull-request checks. Each pool runs one job with serial gates and four parallel coverage partitions. A new drill does not interrupt an active one. Check the commit, age and result of the last completed drill before switching.

### Release rehearsals share the Linux switch

For eligible same-repository PRs and master pushes, `DSH_CI_FAILOVER_LINUX=selfhosted` also routes the credential-free dependency-layout check and both dsh/vendor pack jobs to `vm-backup`. The rehearsals deliberately share the Linux switch: leaving it set to save release minutes also keeps eligible Linux CI jobs self-hosted. Clearing it returns both workloads to their hosted targets for subsequent runs. Manual rehearsals and publication stay hosted.

### What the in-house pool is

`vm-backup`: one shared VM with multiple always-on systemd-managed runner instances. Registrations share its CPU, memory, and disk; their count is not a count of independent machines. Its image must preinstall the Linux system packages for Playwright Chromium and WebKit; CI downloads the lockfile-selected browsers but never runs `apt` on this persistent shared host. Check the latest `serial / linux (self-hosted standby)` run before switching: its aggregate includes browser replay, so a green standby verifies both ordinary capacity and this browser prerequisite.

#### Windows pool

`dsh-win-ci`: 32 always-on runner instances (scheduled tasks `GH-Runner-01`…`GH-Runner-32`) on the in-house Windows CI server (one 96-core / 580 GB machine). Labels: `[self-hosted, dsh-win-ci, windows]`. The image must preinstall Node 24, pnpm, Git (with Git Bash on `PATH`, i.e. `C:\Program Files\Git\bin` — the `bash` tool spawns `bash` by name), PowerShell 7, and enable Developer Mode for symlink support. The general-purpose Windows workspaces and pnpm store must both live on a ReFS volume (`F:`): those installs pass `--package-import-method=clone` on ReFS, which needs that volume layout and the `@reflink/reflink` native module that the system corepack pnpm carries (see [the Windows ReFS store note](../../archived/process/2026-08-30-windows-refs-store-block-clone-install.md)); a rebuilt runner without this layout fails the Windows build gates with TS6231. Check the latest `serial / windows (self-hosted standby)` run before switching: a green standby verifies the pool can execute `check:ci:windows-complete` end-to-end.

### Switch (any repository writer, ~1 minute, no merge)

The two switches are independent: flip only the one whose platform is degraded.

1. Repository **Settings → Secrets and variables → Actions → Variables → New repository variable**: name `DSH_CI_FAILOVER_LINUX` (Linux pool outage) or `DSH_CI_FAILOVER_WINDOWS` (Windows pool outage), value `selfhosted`.
2. Retrigger the required jobs so they resolve the new pool. Jobs already **queued** for hosted labels cannot switch pools in place. Cancel the stuck run and re-run all jobs. A new commit can replace a pull-request run, but a new master push leaves earlier runs queued. Use "Re-run failed jobs" only after a job fails.
3. That is the entire switch. Under the `selfhosted` Linux failover value the workflow also drops `DSH_SNAPSHOT_MAX_CONCURRENCY` to 12 for the shared VM and skips the hosted-path pnpm cache restores because the VM's persistent store serves warm installs. Self-hosted Linux coverage runs two shard lanes of four single-worker instrumented partitions each, and the first shard also runs the exempt suites with two workers; isolated hosted runners derive worker defaults from available CPUs. The Windows switch selects the native Windows pool, where coverage likewise runs two file shards on separate runners with explicit worker limits, and the coverage report merges their blobs.

**Dependabot exception.** Both switches' `selfhosted` legs deliberately exclude `dependabot[bot]`: under self-hosted failover, Dependabot PRs stay queued for the hosted pool rather than executing dependency-supplied code on the persistent VMs. A Dependabot PR that remains queued during an outage is expected behavior, not a failed switch; it completes when the hosted pool recovers. The `blacksmith` value's branches carry no such exclusion, because Blacksmith runners are ephemeral (see the [Blacksmith runner selection](../../../../.github/workflows/ci.yml)).

**Who can flip the variable.** GitHub's API lets any collaborator with write access manage repository variables, so each switch is writer-level, not strictly admin-only. In this repository's trust model that is not an escalation: the runner groups admit all workflows of this private, fork-disabled repository (a deliberate trade to make PR-ref failover possible at all), so any writer could already reach the VMs by pushing a branch workflow. The boundary against untrusted code is repository membership; the variables only route work for members.

## Capacity during failover

With `DSH_CI_FAILOVER_LINUX=selfhosted`, allow for scheduled drills plus main CI and three release-rehearsal jobs per eligible PR or master push. Include both Node compatibility jobs in the estimate. Each runs one gate at a time and downloads its runtime into a temporary directory; the Node 24.22.3 job also builds the workspace.

The [dsh](../../../../.github/workflows/release.yml) and [vendor](../../../../.github/workflows/release-vendor.yml) rehearsals for successive master pushes can build, pack and install concurrently. A later push or manual run does not displace queued or running push checks. Updating a PR cancels its superseded runs. Check current CPU, memory, disk and queue pressure before extending self-hosted operation. A successful drill alone does not establish spare capacity.

When host resources permit extra registrations, use an org registration token (org Settings → Actions → Runners → New runner). Clone an existing runner directory **excluding its identity files** — `rsync -a --exclude '.runner*' --exclude '.credentials*' --exclude '_diag' --exclude '_work' <src>/ <dst>/` (the globs also catch `.runner_migrated`/`.credentials_migrated`, which GitHub writes on migrated runners and which equally trigger the already-configured refusal) — then run `config.sh` (copying `.runner`/`.credentials` verbatim makes it refuse with "already configured"), and **start the listener**: `sudo ./svc.sh install ubuntu && sudo ./svc.sh start`. Registration alone leaves the runner offline; a started service adds a scheduling slot, not CPU or memory.


### Switch back

Delete the `DSH_CI_FAILOVER_LINUX` or `DSH_CI_FAILOVER_WINDOWS` variable (or set it to any value other than `selfhosted` or `blacksmith`). New runs resolve back to their hosted pools. Setting it to `blacksmith` keeps the jobs on Blacksmith until the value changes. Remove any extra instances that were registered during the incident.

### Trust boundary

The variables are writer-manageable repository state; a pull request event itself can neither set them nor read a different value into effect, and the selector expressions live in workflow definitions. Note that under failover, `pull_request` runs execute the PR merge ref's own workflow definition — the boundary against untrusted code is repository membership (private, forking disabled, Dependabot excluded by the `selfhosted` legs; the `blacksmith` legs carry no exclusion), not the variable. Note on runner-group policy: pinning the runner group to the master-ref workflow is **incompatible** with this failover — the failover jobs, including the Node compatibility matrix, are `pull_request` runs evaluated from PR merge refs, and a master-pinned group leaves them queued (observed live on 2026-07-27; the group was widened to all workflows of this repository to unblock the switch). A stricter runner-side policy therefore costs PR failover; the shipped posture accepts repository-scoped, all-workflow group access.

## Alternatives considered

**Merge a workflow change to switch pools.** Rejected because the outage that motivates the switch is exactly the state in which no PR can merge: the required checks are the ones failing. A repository variable is writer-manageable state that takes effect on re-run without a merge.

**Keep the self-hosted pool always in the required path.** Rejected because it trades hosted-pool availability for the in-house VM's, moving a single point of failure rather than adding a fallback. The unset defaults retain hosted targets and the switches provide a reversible, operator-selected self-hosted path; splitting them by platform means an outage on one platform does not retarget the other.

## Consequences

Recovering from a hosted-pool outage is flipping the affected platform's variable (any writer) plus a re-run, with no merge on the critical path. The cost is a second runner topology per platform to keep working: the drills verify only their respective aggregates, and the snapshot-concurrency and cache-restore branches in `ci.yml` carry a `selfhosted` leg (Linux only) that must stay in step with the hosted leg. Splitting the switch by platform adds one more variable to manage but bounds the blast radius of each switch to the jobs of a single platform.
