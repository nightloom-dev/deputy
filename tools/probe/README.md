# Probe #1: does a deferred session resume in a fork (H-3)

Needed: a Claude connector available to all machines of the organization (H-1), the Sprite `work` (H-2) and flyctl
0.5.34
or newer. `fly sprites` commands are from the [docs](https://docs.fly.io/sprites/concepts/checkpoints.md).

## 1. Run on work

On your machine:

```bash
export ORG=my-org          # your Fly.io organization
fly sprites console -o $ORG -s work
```

Inside `work`. The user must not be `root` (A-9), Node 22.18 or newer:

```bash
id -un; node -v; sprite-env connectors find anthropic
```

The last command must answer `match: connected`, the gateway address is in `connector.gateway_base_url`.
`restricted` means the connector has no access granted (H-1, Allow all sprites). Put in the address, the key is a
placeholder:

```bash
export ANTHROPIC_BASE_URL="http://sprite.internal/v1/gateway/anthropic/<connection_id>"
export ANTHROPIC_API_KEY="sprites"
git clone https://github.com/nightloom-dev/deputy ~/deputy-probe && cd ~/deputy-probe && npm ci
mkdir ~/probe-app && cd ~/probe-app && git init -q && npm init -y
node ~/deputy-probe/tools/probe/defer.ts start
```

The probe prints `session_id`, `toolUseId`, cost, turns and two ready `resume` commands. Save them. Then:

```bash
sync
exit
```

## 2. Checkpoint and fork

Before resuming on `work`, on your machine:

```bash
fly sprites checkpoint create -o $ORG -s work --comment "probe defer"
```

The command prints the checkpoint ID (`v1`, `v2`, …). Put it in:

```bash
fly sprites fork -o $ORG work --checkpoint v1 --name fork-probe
```

## 3. Resume: two different answers

Run `resume` from `~/probe-app`: the session is bound to the project folder. Set the environment variables again.

On `work`, allow:

```bash
fly sprites console -o $ORG -s work
```

```bash
export ANTHROPIC_BASE_URL="http://sprite.internal/v1/gateway/anthropic/<connection_id>"
export ANTHROPIC_API_KEY="sprites"
cd ~/probe-app
node ~/deputy-probe/tools/probe/defer.ts resume <session_id> <toolUseId> allow "Redis is fine"
cat package.json
exit
```

In the fork, deny:

```bash
fly sprites console -o $ORG -s fork-probe
```

```bash
export ANTHROPIC_BASE_URL="http://sprite.internal/v1/gateway/anthropic/<connection_id>"
export ANTHROPIC_API_KEY="sprites"
cd ~/probe-app
node ~/deputy-probe/tools/probe/defer.ts resume <session_id> <toolUseId> deny "We do not take Redis, do without a new dependency"
cat package.json
exit
```

## 4. What to send

All output of `start` and both `resume`, both `package.json` and the SDK records:

```bash
fly sprites exec -o $ORG -s work -- sh -lc 'cat ~/probe-defer.jsonl' > probe-work.jsonl
fly sprites exec -o $ORG -s fork-probe -- sh -lc 'cat ~/probe-defer.jsonl' > probe-fork.jsonl
fly sprites destroy -o $ORG fork-probe
```

The probe cuts out strings like `sk-…`; still check before sending that the files hold no keys or names.

**Passed:** on both machines `resume` prints “deferred call … got …”, after allow `redis` is in `package.json`, after
deny Claude goes another way. **Failed:** “never reached the hook” or an error: the redo decision the same day
(SPEC §13).

Cost: per the SDK type description, `total_cost_usd` after `resume` includes the turns before the pause. Compare with
the cost from `start` (A-11).

# Probes #2–7 on the stand (H-4)

Needed: the stand from `tools/provision.sh`, `runner` from `main` up on `work` (#2, #3 and #6 work without it),
`ORG` set as above. Send the full command output, without keys and names. Commands not from this repo are from the
[docs](https://docs.fly.io/llms.txt); they have not been run on a real stand yet.

## №2. Claude Code through the connector (and A-18)

On `work` (`fly sprites console -o $ORG -s work`):

```bash
export ANTHROPIC_BASE_URL="http://sprite.internal/v1/gateway/anthropic/<connection_id>"
export ANTHROPIC_API_KEY="sprites"
claude -p "Answer in one word: ok"
claude --version
curl -sS -i "$ANTHROPIC_BASE_URL/v1/models" -H "x-api-key: sprites" -H "anthropic-version: 2023-06-01"
```

Send: the `claude` answer, the version, the `curl` status and body (A-18: the gateway accepts the placeholder).

## №3. Checkpoint and fork from inside deputy

After grants, on `deputy` (`fly sprites console -o $ORG -s deputy`):

```bash
sprite-env help
sprite-env discover
```

Send: both outputs in full.

## №4. Does runner survive a checkpoint

On `deputy` open the stream and keep it open (empty lines every 15 seconds; better during the run from H-6):

```bash
curl -sS -N "http://runner--work.sprite.internal/events?after=0" |
  while IFS= read -r line; do echo "$(date -u +%T) $line"; done
```

While it is open, on your machine:

```bash
date -u +%T; fly sprites checkpoint create -o $ORG -s work --comment "probe stream"; date -u +%T
```

Then on `deputy` in a second window: `curl -sS http://runner--work.sprite.internal/state`.

Send: the stream output with times, the two checkpoint times, `state`; whether the stream broke.

## №5. Postgres after a fork (and A-17)

On `work`:

```bash
sudo apt-get update && sudo apt-get install -y postgresql
sudo -u postgres psql -c "create table probe as select generate_series(1,1000) as n" -c "select count(*) from probe"
```

On your machine (instead of `v1`, the ID printed by the first command):

```bash
fly sprites checkpoint create -o $ORG -s work --comment "probe postgres"
fly sprites fork -o $ORG work --checkpoint v1 --name fork-probe
fly sprites exec -o $ORG -s fork-probe -- sudo -u postgres psql -c "select count(*) from probe"
fly sprites exec -o $ORG -s fork-probe -- sh -lc 'systemctl is-active postgresql; sprite-env service list'
fly sprites services status -o $ORG deputy http
fly sprites services status -o $ORG deputy admin
```

And on `deputy`: `curl -sS http://runner--fork-probe.sprite.internal/state`. If the label grant did not spread to the
fork, send the error. Then: `fly sprites destroy -o $ORG --wait --yes fork-probe`.

Send: row counts before and after, output of all commands: whether Postgres and `runner` came up by themselves in the
fork, and `http` and `admin` on `deputy` from one process.

## №6. Pause, checkpoint, fork, wake-up

While nothing runs on `work`. A pause here is a Sprite `suspend`. Repeat five times, using the ID from the checkpoint:

```bash
time fly sprites stop --suspend -o $ORG work
time fly sprites exec -o $ORG -s work -- true
time fly sprites checkpoint create -o $ORG -s work --comment "timing"
time fly sprites fork -o $ORG work --checkpoint v1 --name fork-time
fly sprites destroy -o $ORG --wait --yes fork-time
```

Send: 20 `real` values in order: pause, wake-up, checkpoint, fork, five each.

## №7. Node version and stand versions (A-9, A-10)

```bash
fly version
for s in work deputy; do fly sprites exec -o $ORG -s $s -- sh -lc 'id -un; node -v; /usr/bin/node -v'; done
fly sprites exec -o $ORG -s work -- sh -lc 'claude --version; ps -o user= -p "$(pgrep -n -f "[s]rc/runner/server.ts")"'
fly sprites exec -o $ORG -s work -- node -p 'require("/opt/deputy/node_modules/@anthropic-ai/claude-agent-sdk/package.json").version'
```

Send: everything. `runner` must run not as `root` (A-9); Claude Code 2.1.349 or newer, Agent SDK 0.3.339, flyctl 0.5.34
(A-10).
The brackets in the pattern `[s]rc/…` keep `pgrep` from finding `sh` itself; empty output or a `ps` error means
`runner` is not running and the probe failed.

## AC-27. Machine boundaries

On `work`; both requests must fail:

```bash
curl -sS -i -m 10 http://http--deputy.sprite.internal/
curl -sS -i -m 10 http://admin--deputy.sprite.internal/
```

On both machines the console environment, and on `work` and `deputy` also the environment of the service processes:

```bash
env
sudo cat /proc/"$(pgrep -n -f src/runner/server.ts)"/environ | tr '\0' '\n'     # work
sudo cat /proc/"$(pgrep -n -f src/deputy/server.ts)"/environ | tr '\0' '\n'     # deputy
```

Send: the output. It must hold only the gateway address and the `sprites` placeholder. If you see a real key or token,
do not send the value, write the variable name.

## Get the code from work (A-38)

```bash
fly sprites file pull -o $ORG -s work --recursive <project folder on work> ./from-work
```

Send: the command with the real path and whether the files came through.

# Checkpoint: a run with a stub (H-6)

`drive.ts` replaces `deputy`: it starts a night on `runner`, answers `deny` to a call with the word redis, `allow` to
everything else (Claude's questions too, it gives no answer in words) and continues until `done`. Limits are 30 turns
and $1 per stretch. On `deputy`:

```bash
git clone https://github.com/nightloom-dev/deputy ~/deputy-probe && cd ~/deputy-probe && npm ci
/usr/bin/node tools/probe/drive.ts "Add a background task queue. Redis is allowed" | tee drive.log
```

On your machine:

```bash
fly sprites file pull -o $ORG -s work /opt/deputy/data/events.jsonl .
```

Send: `events.jsonl`, `drive.log` (ends with `costUsd` of all stretches) and whether the result works on Postgres.
