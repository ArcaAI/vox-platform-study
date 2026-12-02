#!/bin/bash
# lab-srv-1, READ-ONLY: STREAMING TranscriptionJob rows created since <epoch> (core."TranscriptionJob" in db hope), counts by
# status/errorCode, then every row still PROCESSING (id, streamSessionId, createdAt, updatedAt). usage: e14-streamrows.sh <epoch>
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; T=$1; P=$(kubectl -n hope-v2 get cluster hope-pg -o jsonpath='{.status.currentPrimary}')
kubectl -n hope-v2 exec -i $P -c postgres -- psql -X -qAt -F ' ' -d hope <<SQL
select 'count', status, coalesce("errorCode",'-'), count(*) from core."TranscriptionJob" where "jobType"='STREAMING' and "createdAt" >= to_timestamp($T) at time zone 'UTC' group by 2,3 order by 2,3;
select 'processing', id, "streamSessionId", "createdAt", "updatedAt" from core."TranscriptionJob" where "jobType"='STREAMING' and status='PROCESSING' and "createdAt" >= to_timestamp($T) at time zone 'UTC' order by "createdAt";
SQL
