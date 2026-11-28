# UAT (beta) environment

Beta features go to the `uat` branch first, get tested on the UAT site, and are
merged to `main` (which auto-deploys production) only after you're happy with them.

```
feature branch ──PR──▶ uat ──(test on UAT site)──PR──▶ main ──▶ production
```

| | Production | UAT |
|---|---|---|
| Branch | `main` | `uat` |
| Backend | `teleprompter-backend` on :8080 | `sat-uat-backend` on :8090 |
| Database | `teleprompter-db` :5432 | `sat-uat-db` :5433 (own volume) |
| Server path | `/root/opt/apps/SAT` | `/root/opt/apps/SAT-uat` |
| Env file | `.env.production` | `.env.uat` (untracked) |
| Public API | `sat-jgm-backend.duckdns.org` | `uat.sat-jgm-backend.duckdns.org` |
| Frontend | Vercel production | Vercel preview for branch `uat` |
| ProPresenter | on | **off** by default |
| Workflow | `deploy.yml` | `deploy-uat.yml` |

UAT has CPU/memory caps (`docker-compose.uat.yml`, overridable via
`UAT_BACKEND_CPUS/MEM`, `UAT_DB_CPUS/MEM` in `.env.uat`) so it can't starve prod.

## One-time setup

1. **Server clone** (on the VPS):
   ```bash
   git clone https://github.com/Joelkott/SAT.git /root/opt/apps/SAT-uat
   cd /root/opt/apps/SAT-uat && git checkout uat
   cp .env.uat.example .env.uat && nano .env.uat   # new passwords + AUTH_SECRET
   docker compose -p sat-uat -f docker-compose.uat.yml --env-file .env.uat up -d --build
   bash scripts/uat-sync-db.sh                      # optional: copy prod data in
   ```
2. **Public HTTPS route** — add to `/etc/caddy/Caddyfile` (DuckDNS resolves
   subdomains automatically; Caddy fetches the cert), then `systemctl reload caddy`:
   ```
   uat.sat-jgm-backend.duckdns.org {
       reverse_proxy localhost:8090
   }
   ```
3. **GitHub**: create environment `uat`; add secret `UAT_DEPLOY_PATH=/root/opt/apps/SAT-uat`
   (plus `DEPLOY_HOST/USER/SSH_KEY/PORT` if those are environment-scoped to `production`).
4. **Vercel** → Settings → Environment Variables, scope *Preview*, branch `uat`:
   `NEXT_PUBLIC_API_URL=https://uat.sat-jgm-backend.duckdns.org/api`, `NEXT_PUBLIC_APP_ENV=uat`.
   UAT site URL: the branch alias `…-git-uat-….vercel.app` (stable across deploys).

## Day to day

- Ship a beta: merge/push to `uat` → auto-deploys UAT.
- Refresh UAT data from prod: `bash scripts/uat-sync-db.sh` on the VPS.
- Promote: open a PR `uat → main` (Verify runs on it), merge → production deploys.
- Hotfix on `main`? Merge `main` back into `uat` afterwards to keep them in line.
