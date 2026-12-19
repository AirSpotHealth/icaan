#!/usr/bin/env bash
set -euo pipefail
[[ "$AWS_REGION" == ap-southeast-2 && "$PRODUCTION_INSTANCE" =~ ^i-[0-9a-f]+$ ]]
[[ "$NEXT_PUBLIC_API_URL" == https://* && "$NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN" == pk.* ]]
tag="$GITHUB_SHA-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"
for service in api web; do
  repo="icaan/$service"
  image="$REGISTRY/$repo:$tag"
  if [[ "$service" == web ]]; then
    docker build -t "$image" -f apps/web/Dockerfile --build-arg NEXT_PUBLIC_API_URL --build-arg NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN .
  else
    docker build -t "$image" services/api
  fi
  docker push "$image"
  digest=$(aws ecr describe-images --repository-name "$repo" --image-ids imageTag="$tag" --query 'imageDetails[0].imageDigest' --output text)
  [[ "$digest" =~ ^sha256:[0-9a-f]{64}$ ]]
  if [[ "$service" == api ]]; then api_digest=$digest; else web_digest=$digest; fi
done
params=$(jq -cn --arg api "$api_digest" --arg web "$web_digest" '{ApiDigest:[$api],WebDigest:[$web]}')
head_sha=$(git ls-remote --exit-code origin "refs/heads/$GITHUB_REF_NAME" | cut -f1)
if [[ "$head_sha" != "$GITHUB_SHA" ]]; then
  echo "A newer revision is already on the production branch."
  exit 0
fi
command=$(aws ssm send-command --document-name ICAAN-DeployProduction --instance-ids "$PRODUCTION_INSTANCE" --parameters "$params" --query Command.CommandId --output text)
for ((attempt=0; attempt<180; attempt++)); do
  status=$(aws ssm list-command-invocations --command-id "$command" --instance-id "$PRODUCTION_INSTANCE" --query 'CommandInvocations[0].Status' --output text)
  case "$status" in
    Success)
      curl --fail --silent --show-error --max-time 15 --retry 3 "$NEXT_PUBLIC_API_URL/healthz" | jq -e '.status == "ok"' >/dev/null
      curl --fail --silent --show-error --max-time 15 --retry 3 "$NEXT_PUBLIC_API_URL/" >/dev/null
      exit 0
      ;;
    Pending|InProgress|Delayed|None) sleep 5 ;;
    *) echo "Production deployment $command ended with $status" >&2; exit 1 ;;
  esac
done
echo "Production deployment $command exceeded the observation timeout" >&2
exit 1
