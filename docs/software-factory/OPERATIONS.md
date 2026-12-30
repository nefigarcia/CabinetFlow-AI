# Software Factory — operations

## Local use (no credentials needed)

```bash
cd software-factory
cp .env.example .env            # factory settings only — never app credentials
npm run sf -- status            # switches, budget, model routing, agents
npm run sf -- scan              # deterministic scan → backlog
npm run sf -- eval              # design benchmark, fixture mode
npm run sf -- run               # one full cycle (mock models unless SF_LIVE_AI_ENABLED=true)
npm run sf -- report
npm run sf -- audit-verify
npx vitest run                  # factory test suite
```

If your shell has `DATABASE_URL` / JWT secrets exported (e.g. from the app's `.env`), the factory
refuses to start. Run it from a clean shell.

## Turning on live AI (paid)

1. Create **dedicated** API keys for the factory and set provider-side spend limits.
2. In `software-factory/.env`: `SF_ANTHROPIC_API_KEY=…` (and/or `SF_OPENAI_API_KEY=…`).
3. Every routed model needs a verified entry in `config/pricing.json`; otherwise calls are refused.
   Add OpenAI prices before routing any role to OpenAI.
4. Keep the budget conservative (`SF_DAILY_BUDGET_USD=5`, `SF_MONTHLY_BUDGET_USD=100`).
5. `SF_LIVE_AI_ENABLED=true`, then `npm run sf -- status` — each role must show `live`.
6. Run `npm run sf -- run` once manually and read the report before enabling the schedule.

## Hostinger VPS (prepared, not deployed)

```bash
# on the VPS, in a checkout of the repository
docker build -f software-factory/docker/Dockerfile \
  --build-arg SF_COMMIT=$(git rev-parse --short HEAD) -t cabinetflow-factory .
cp software-factory/.env.example software-factory/.env   # edit; chmod 600
docker compose -f software-factory/docker/docker-compose.yml run --rm factory status
```

Schedule with host cron (one short-lived container per cycle, no long-running agent process):

```cron
# daily cycle at 06:00 UTC; rebuild weekly to analyse the latest main
0 6 * * *  cd /opt/cabinetflow && docker compose -f software-factory/docker/docker-compose.yml run --rm factory run --scheduled >> /var/log/cabinetflow-factory.log 2>&1
0 5 * * 1  cd /opt/cabinetflow && git pull --ff-only && docker build -f software-factory/docker/Dockerfile --build-arg SF_COMMIT=$(git rev-parse --short HEAD) -t cabinetflow-factory . >> /var/log/cabinetflow-factory.log 2>&1
```

Scheduled runs do nothing until `SOFTWARE_FACTORY_ENABLED=true`.

Isolation in the compose file: non-root user, read-only root filesystem, `cap_drop: ALL`,
`no-new-privileges`, pid/memory/CPU limits, a single named data volume, **no Docker socket and no
host mounts**. The image is built with `.dockerignore` excluding every `.env`.

## Kill switches

| Action | How |
|---|---|
| Stop everything immediately | `SF_EMERGENCY_STOP=true` (every model call and cycle aborts) |
| Stop scheduled runs | `SOFTWARE_FACTORY_ENABLED=false` or remove the cron line |
| Stop spending | `SF_LIVE_AI_ENABLED=false` (falls back to the mock) |
| Cap spending | `SF_DAILY/WEEKLY/MONTHLY_BUDGET_USD`, `SF_MAX_COST_PER_TASK_USD` |

## Approving protected (L3) work

Agents can never approve their own protected operations. A human approves one exact operation from an
interactive terminal (`approve` refuses non-interactive runs):

```bash
npm run sf -- approve operation.json --by human:nefi
```

The approval is fingerprinted to that operation and recorded in the hash-chained audit log.

## Data & retention

`SF_DATA_DIR` holds `work-items.json`, `audit.jsonl`, `budget-ledger.jsonl`, `usage.jsonl`,
`benchmarks.jsonl`, `state.json`, `approvals.json`, `reports/`. All content is redacted before
writing. Back the volume up with the VPS backups; CI artifacts are kept 14 days.
