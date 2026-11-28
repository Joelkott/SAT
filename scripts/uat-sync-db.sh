#!/usr/bin/env bash
# Copy the production database into UAT so beta testing uses real songs/data.
# Run ON THE VPS. Read-only against prod (pg_dump); overwrites the UAT DB.
#   bash scripts/uat-sync-db.sh
set -euo pipefail
PROD_DB=teleprompter-db
UAT_DB=sat-uat-db
echo "Dumping prod ($PROD_DB) -> restoring into UAT ($UAT_DB). UAT data will be replaced."
docker exec "$PROD_DB" pg_dump -U teleprompter_user -d teleprompter --clean --if-exists --no-owner \
  | docker exec -i "$UAT_DB" psql -q -U teleprompter_user -d teleprompter -v ON_ERROR_STOP=0 >/dev/null
# Drop prod's logins: auth bootstrap only creates *missing* users, so this
# makes the restart recreate them from .env.uat (UAT passwords, not prod's).
docker exec "$UAT_DB" psql -q -U teleprompter_user -d teleprompter -c 'DELETE FROM users' >/dev/null
docker restart sat-uat-backend >/dev/null
echo "Done. Songs in UAT: $(docker exec "$UAT_DB" psql -tA -U teleprompter_user -d teleprompter -c 'select count(*) from songs')"
