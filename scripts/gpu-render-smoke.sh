#!/bin/sh
# Repeatable HTTP-only acceptance smoke for the business server and ComfyUI.
# It never sends an Authorization header or prints an API key, and never retries an ambiguous submission.
set -eu

BUSINESS_API_ORIGIN=${BUSINESS_API_ORIGIN:-http://127.0.0.1:8787}
# ComfyUI is an independently operated remote compute node. It must be explicit.
COMFYUI_ORIGIN=${COMFYUI_ORIGIN:-}
REQUIRED_UNET_NAME=${REQUIRED_UNET_NAME:-}
WARDROBE_ASSET_ID=${WARDROBE_ASSET_ID:-}
PORTRAIT_ASSET_ID=${PORTRAIT_ASSET_ID:-}
POSE_ASSET_ID=${POSE_ASSET_ID:-}
WORKFLOW_JSON_FILE=${WORKFLOW_JSON_FILE:-}
PROMPT=${PROMPT:-}
readonly BUSINESS_API_ORIGIN COMFYUI_ORIGIN REQUIRED_UNET_NAME WARDROBE_ASSET_ID PORTRAIT_ASSET_ID POSE_ASSET_ID WORKFLOW_JSON_FILE PROMPT

TASK_ID=
TMP_DIR=
REQUEST_STATUS=000

cleanup() {
  if [ -n "${TMP_DIR}" ] && [ -d "${TMP_DIR}" ]; then
    rm -rf "${TMP_DIR}"
  fi
}

finish() {
  status=$?
  if [ "$status" -ne 0 ] && [ -n "${TASK_ID}" ]; then
    printf 'TASK_ID=%s (retain this task for manual recovery)\n' "$TASK_ID" >&2
  fi
  cleanup
  exit "$status"
}
trap finish EXIT

blocked() {
  printf 'BLOCKED: %s\n' "$*" >&2
  exit 2
}

fail() {
  printf 'FAIL: %s\n' "$*" >&2
  exit 1
}

if ! command -v curl >/dev/null 2>&1; then blocked 'curl is required'
fi
if ! command -v jq >/dev/null 2>&1; then blocked 'jq is required'
fi

if [ -z "$COMFYUI_ORIGIN" ]; then
  printf 'CONFIGURATION_REQUIRED: COMFYUI_ORIGIN must be set to the independently operated ComfyUI HTTP origin.\n' >&2
  blocked 'remote ComfyUI origin is not configured'
fi
[ -n "$WARDROBE_ASSET_ID" ] || blocked 'WARDROBE_ASSET_ID is required'
[ -n "$PORTRAIT_ASSET_ID" ] || blocked 'PORTRAIT_ASSET_ID is required'
[ -n "$POSE_ASSET_ID" ] || blocked 'POSE_ASSET_ID is required'
[ -n "$WORKFLOW_JSON_FILE" ] || blocked 'WORKFLOW_JSON_FILE is required'
[ -n "$PROMPT" ] || blocked 'PROMPT is required'
[ -r "$WORKFLOW_JSON_FILE" ] || fail "workflow file is not readable: $WORKFLOW_JSON_FILE"

if ! jq -e 'type == "object" and length > 0' "$WORKFLOW_JSON_FILE" >/dev/null 2>&1; then
  fail "workflow file is not a non-empty JSON object: $WORKFLOW_JSON_FILE"
fi
if ! model_loader=$(jq -c -e '
  [to_entries[]
    | select(
        .value.class_type == "UNETLoader"
        or .value.class_type == "UnetLoaderGGUF"
        or .value.class_type == "UnetLoaderGGUFAdvanced"
      )
  ]
  | if length > 0 then .[0] else error("workflow has no supported model loader") end
' "$WORKFLOW_JSON_FILE"); then
  fail "workflow must contain a supported model loader (UNETLoader, UnetLoaderGGUF, or UnetLoaderGGUFAdvanced)"
fi
MODEL_LOADER_CLASS=$(printf '%s' "$model_loader" | jq -r '.value.class_type')
WORKFLOW_UNET_NAME=$(printf '%s' "$model_loader" | jq -r '.value.inputs.unet_name // empty')
[ -n "$MODEL_LOADER_CLASS" ] || fail 'workflow model loader class is missing'
[ -n "$WORKFLOW_UNET_NAME" ] || fail "workflow model loader $MODEL_LOADER_CLASS has no unet_name"
MODEL_CONTEXT="loader=$MODEL_LOADER_CLASS model=$WORKFLOW_UNET_NAME"

TMP_DIR=$(mktemp -d "${TMPDIR:-/tmp}/gpu-render-smoke.XXXXXX") || blocked 'cannot create a temporary directory'

# request writes the response to the first argument and leaves the HTTP code in
# REQUEST_STATUS. Return 2 for a transport failure and 1 for a non-2xx response.
request() {
  output=$1
  shift
  if REQUEST_STATUS=$(curl -sS --connect-timeout 5 --max-time 45 -o "$output" -w '%{http_code}' "$@"); then
    case "$REQUEST_STATUS" in
      2??) return 0 ;;
      *) return 1 ;;
    esac
  fi
  REQUEST_STATUS=000
  return 2
}

urlencode() {
  printf '%s' "$1" | jq -sRr @uri
}

require_response() {
  request_rc=$1
  description=$2
  if [ "$request_rc" -eq 2 ]; then
    blocked "$description is unreachable (HTTP transport failed)"
  fi
  fail "$description returned HTTP $REQUEST_STATUS"
}

check_asset() {
  asset_id=$1
  expected_kind=$2
  role=$3
  asset_file="$TMP_DIR/asset-${role}.json"
  encoded_id=$(urlencode "$asset_id")
  if request "$asset_file" "$BUSINESS_API_ORIGIN/api/assets/$encoded_id"; then
    :
  else
    request_rc=$?
    require_response "$request_rc" "business asset $role"
  fi
  if ! jq -e --arg id "$asset_id" --arg kind "$expected_kind" \
    '.data.id == $id and .data.kind == $kind and (.data.extension | type == "string")' \
    "$asset_file" >/dev/null 2>&1; then
    fail "asset $role ($asset_id) is missing or has the wrong kind; expected $expected_kind"
  fi
  extension=$(jq -r '.data.extension' "$asset_file")
  case "$extension" in
    png|jpg|webp) : ;;
    *) fail "asset $role has unsupported extension: $extension" ;;
  esac
}

download_asset() {
  asset_id=$1
  role=$2
  encoded_id=$(urlencode "$asset_id")
  case "$role" in
    portrait) extension_for_role=$portrait_extension ;;
    wardrobe) extension_for_role=$wardrobe_extension ;;
    pose) extension_for_role=$pose_extension ;;
    *) fail "unknown asset role: $role" ;;
  esac
  output="$TMP_DIR/${role}.${extension_for_role}"
  if request "$output" "$BUSINESS_API_ORIGIN/api/assets/$encoded_id/content"; then
    :
  else
    request_rc=$?
    require_response "$request_rc" "business asset content $role"
  fi
  [ -s "$output" ] || fail "business asset content $role was empty"
}

upload_to_comfy() {
  input_file=$1
  remote_name=$2
  response_file="$TMP_DIR/upload-${remote_name}.json"
  if UPLOAD_STATUS=$(curl -sS --connect-timeout 5 --max-time 45 -o "$response_file" -w '%{http_code}' \
    -F "image=@${input_file};filename=${remote_name}" \
    -F 'type=input' -F 'overwrite=true' \
    "$COMFYUI_ORIGIN/upload/image"); then
    case "$UPLOAD_STATUS" in
      2??) : ;;
      *) fail "ComfyUI /upload/image returned HTTP $UPLOAD_STATUS for $remote_name" ;;
    esac
  else
    blocked "ComfyUI /upload/image is unreachable"
  fi
}

health_file="$TMP_DIR/business-health.json"
if request "$health_file" "$BUSINESS_API_ORIGIN/healthz"; then
  jq -e '.data.status == "ok"' "$health_file" >/dev/null 2>&1 || fail 'business /healthz returned an invalid payload'
else
  request_rc=$?
  require_response "$request_rc" 'business /healthz'
fi

comfy_health_file="$TMP_DIR/comfy-system-stats.json"
if request "$comfy_health_file" "$COMFYUI_ORIGIN/system_stats"; then
  jq -e 'type == "object"' "$comfy_health_file" >/dev/null 2>&1 || fail 'ComfyUI /system_stats returned an invalid payload'
else
  request_rc=$?
  require_response "$request_rc" 'ComfyUI /system_stats'
fi

model_info_file="$TMP_DIR/comfy-${MODEL_LOADER_CLASS}.json"
if request "$model_info_file" "$COMFYUI_ORIGIN/object_info/$MODEL_LOADER_CLASS"; then
  if ! jq -e --arg loader "$MODEL_LOADER_CLASS" --arg required "$WORKFLOW_UNET_NAME" \
    '.[$loader].input.required.unet_name[0] | index($required) != null' \
    "$model_info_file" >/dev/null 2>&1; then
    blocked "workflow model is missing from ComfyUI ($MODEL_CONTEXT)"
  fi
  if [ -n "$REQUIRED_UNET_NAME" ] && [ "$REQUIRED_UNET_NAME" != "$WORKFLOW_UNET_NAME" ]; then
    blocked "REQUIRED_UNET_NAME does not match workflow model ($MODEL_CONTEXT; required=$REQUIRED_UNET_NAME)"
  fi
else
  request_rc=$?
  if [ "$request_rc" -eq 2 ]; then
    blocked "ComfyUI /object_info/$MODEL_LOADER_CLASS is unreachable (HTTP transport failed; $MODEL_CONTEXT)"
  fi
  blocked "ComfyUI /object_info/$MODEL_LOADER_CLASS returned HTTP $REQUEST_STATUS; cannot verify workflow model ($MODEL_CONTEXT)"
fi

check_asset "$WARDROBE_ASSET_ID" wardrobe wardrobe
wardrobe_extension=$extension
check_asset "$PORTRAIT_ASSET_ID" reference portrait
portrait_extension=$extension
check_asset "$POSE_ASSET_ID" reference pose
pose_extension=$extension

# The first three LoadImage nodes are bound to the three uploaded business assets.
# The default Qwen 2509 API workflow uses this order: portrait, wardrobe, pose.
portrait_name="gpu-smoke-portrait.${portrait_extension}"
wardrobe_name="gpu-smoke-wardrobe.${wardrobe_extension}"
pose_name="gpu-smoke-pose.${pose_extension}"
download_asset "$PORTRAIT_ASSET_ID" portrait
download_asset "$WARDROBE_ASSET_ID" wardrobe
download_asset "$POSE_ASSET_ID" pose
upload_to_comfy "$TMP_DIR/portrait.${portrait_extension}" "$portrait_name"
upload_to_comfy "$TMP_DIR/wardrobe.${wardrobe_extension}" "$wardrobe_name"
upload_to_comfy "$TMP_DIR/pose.${pose_extension}" "$pose_name"

if ! WORKFLOW_JSON=$(jq --arg prompt "$PROMPT" --arg portrait "$portrait_name" --arg wardrobe "$wardrobe_name" --arg pose "$pose_name" '
  [to_entries[] | select(.value.class_type == "LoadImage")] as $loads
  | if ($loads | length) < 3 then error("workflow must contain at least three LoadImage nodes")
    else
      reduce ($loads | to_entries[]) as $entry (.;
        .[$entry.value.key].inputs.image = ([$portrait, $wardrobe, $pose][($entry.key | tonumber)])
      )
      | with_entries(
          if .value.class_type == "TextEncodeQwenImageEditPlus"
          then .value.inputs.prompt = $prompt
          else .
          end
        )
    end
' "$WORKFLOW_JSON_FILE"); then
  fail 'workflow must contain three ordered LoadImage nodes and valid JSON inputs'
fi

recipe_name="gpu-render-smoke-$(date -u '+%Y%m%dT%H%M%SZ')-$$"
recipe_body=$(jq -n \
  --arg name "$recipe_name" --arg prompt "$PROMPT" \
  --arg wardrobe "$WARDROBE_ASSET_ID" --arg portrait "$PORTRAIT_ASSET_ID" --arg pose "$POSE_ASSET_ID" \
  '{name: $name, version: 1, recipe: {acceptance: "ComfyUI Qwen Image Edit 2509", prompt: $prompt}, inputs: [
    {inputKind: "portrait", assetId: $portrait, snapshot: {role: "portrait"}, position: 0},
    {inputKind: "wardrobe", assetId: $wardrobe, snapshot: {role: "wardrobe"}, position: 1},
    {inputKind: "pose", assetId: $pose, snapshot: {role: "pose"}, position: 2}
  ]}')
recipe_response="$TMP_DIR/recipe.json"
if request "$recipe_response" -X POST \
  -H 'content-type: application/json' \
  --data "$recipe_body" \
  "$BUSINESS_API_ORIGIN/api/render/recipes"; then
  :
else
  request_rc=$?
  require_response "$request_rc" 'business recipe submission'
fi
recipe_id=$(jq -r '.data.id // empty' "$recipe_response")
[ -n "$recipe_id" ] || fail 'recipe response did not contain data.id'

# The same JSON and key are submitted twice. The server must return the same task id.
idempotency_key="gpu-smoke-$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')"
task_body=$(jq -n \
  --arg recipeId "$recipe_id" --arg prompt "$PROMPT" \
  --arg wardrobe "$WARDROBE_ASSET_ID" --arg portrait "$PORTRAIT_ASSET_ID" --arg pose "$POSE_ASSET_ID" \
  --argjson workflow "$WORKFLOW_JSON" \
  '{recipeId: $recipeId, workflow: $workflow, inputs: [
    {inputKind: "portrait", assetId: $portrait, snapshot: {role: "portrait"}, position: 0},
    {inputKind: "wardrobe", assetId: $wardrobe, snapshot: {role: "wardrobe"}, position: 1},
    {inputKind: "pose", assetId: $pose, snapshot: {role: "pose"}, position: 2}
  ], metadata: {prompt: $prompt, acceptance: "gpu-render-smoke"}}')
task_response="$TMP_DIR/task-first.json"
if request "$task_response" -X POST \
  -H 'content-type: application/json' -H "Idempotency-Key: $idempotency_key" \
  --data "$task_body" \
  "$BUSINESS_API_ORIGIN/api/render/tasks"; then
  :
else
  request_rc=$?
  if [ "$request_rc" -eq 2 ]; then blocked 'task submission transport failed; do not retry an unknown /prompt submission'; fi
  case "$REQUEST_STATUS" in
    202|503) : ;;
    *) fail "business task submission returned HTTP $REQUEST_STATUS" ;;
  esac
fi
TASK_ID=$(jq -r '.data.task.id // empty' "$task_response")
[ -n "$TASK_ID" ] || fail 'task response did not contain data.task.id'

replay_response="$TMP_DIR/task-replay.json"
if request "$replay_response" -X POST \
  -H 'content-type: application/json' -H "Idempotency-Key: $idempotency_key" \
  --data "$task_body" \
  "$BUSINESS_API_ORIGIN/api/render/tasks"; then
  :
else
  request_rc=$?
  if [ "$request_rc" -eq 2 ]; then blocked 'idempotency replay transport failed'; fi
  fail "idempotency replay returned HTTP $REQUEST_STATUS"
fi
replay_task_id=$(jq -r '.data.task.id // empty' "$replay_response")
[ "$replay_task_id" = "$TASK_ID" ] || fail "idempotency replay returned task $replay_task_id instead of $TASK_ID"
printf 'Task %s accepted; idempotency replay returned the same task id.\n' "$TASK_ID"

poll=0
final_response=
while [ "$poll" -lt 120 ]; do
  poll=$((poll + 1))
  task_view="$TMP_DIR/task-view.json"
  encoded_task_id=$(urlencode "$TASK_ID")
  if request "$task_view" "$BUSINESS_API_ORIGIN/api/render/tasks/$encoded_task_id"; then
    :
  else
    request_rc=$?
    require_response "$request_rc" 'business task query'
  fi
  task_status=$(jq -r '.data.task.status // empty' "$task_view")
  case "$task_status" in
    succeeded) final_response="$task_view"; break ;;
    failed|cancelled|completed) fail "task $TASK_ID reached terminal status $task_status before a successful result" ;;
  esac

  reconcile_response="$TMP_DIR/reconcile.json"
  if request "$reconcile_response" -X POST "$BUSINESS_API_ORIGIN/api/render/tasks/$encoded_task_id/reconcile"; then
    :
  else
    request_rc=$?
    if [ "$request_rc" -eq 2 ]; then blocked 'business reconcile transport failed'; fi
    case "$REQUEST_STATUS" in
      409)
        printf 'BLOCKED: task %s is unknown_submission; attach a known ComfyUI promptId before reconciling.\n' "$TASK_ID" >&2
        printf '  curl -sS -X POST -H "content-type: application/json" -d '\''{"promptId":"<known-prompt-id>"}'\'' %s/api/render/tasks/%s/reconcile\n' "$BUSINESS_API_ORIGIN" "$encoded_task_id" >&2
        exit 2
        ;;
      503) : ;; # retry reconciliation; this never resubmits /prompt
      422) fail "task $TASK_ID reached terminal_failure during reconcile" ;;
      *) fail "business reconcile returned HTTP $REQUEST_STATUS" ;;
    esac
  fi
  reconciled_status=$(jq -r '.data.task.status // empty' "$reconcile_response")
  case "$reconciled_status" in
    succeeded) final_response="$reconcile_response"; break ;;
    failed|cancelled|completed) fail "task $TASK_ID reached terminal status $reconciled_status" ;;
  esac
  sleep 3
done
[ -n "$final_response" ] || fail "task $TASK_ID did not succeed within the polling window"

results_response="$TMP_DIR/results.json"
if request "$results_response" "$BUSINESS_API_ORIGIN/api/render/tasks/$encoded_task_id/results"; then
  :
else
  request_rc=$?
  require_response "$request_rc" 'business task results'
fi
result_count=$(jq -r '.data | if type == "array" then length else -1 end' "$results_response")
[ "$result_count" -gt 0 ] || fail "task $TASK_ID succeeded without non-empty results"
result_status=$(jq -r '.data[0].status // empty' "$results_response")
[ "$result_status" = succeeded ] || fail "first result has status $result_status, expected succeeded"
result_asset_id=$(jq -r '.data[0].assetId // empty' "$results_response")
[ -n "$result_asset_id" ] || fail 'first result did not contain assetId'

# Verify the ComfyUI-side history, queue, and view records without submitting /prompt again.
prompt_id=$(jq -r '.data.job.externalJobId // empty' "$final_response")
[ -n "$prompt_id" ] || fail 'successful task did not expose the ComfyUI prompt id'
encoded_prompt_id=$(urlencode "$prompt_id")
history_response="$TMP_DIR/history.json"
if request "$history_response" "$COMFYUI_ORIGIN/history/$encoded_prompt_id"; then
  jq -e --arg prompt_id "$prompt_id" 'type == "object" and has($prompt_id)' "$history_response" >/dev/null 2>&1 || fail 'ComfyUI /history did not contain the accepted prompt'
else
  request_rc=$?
  require_response "$request_rc" 'ComfyUI /history'
fi
queue_response="$TMP_DIR/queue.json"
if request "$queue_response" "$COMFYUI_ORIGIN/queue"; then
  jq -e 'type == "object" and has("queue_running") and has("queue_pending")' "$queue_response" >/dev/null 2>&1 || fail 'ComfyUI /queue returned an invalid payload'
else
  request_rc=$?
  require_response "$request_rc" 'ComfyUI /queue'
fi
output_filename=$(jq -r '.data[0].snapshot.output.filename // empty' "$results_response")
output_subfolder=$(jq -r '.data[0].snapshot.output.subfolder // ""' "$results_response")
output_type=$(jq -r '.data[0].snapshot.output.type // "output"' "$results_response")
[ -n "$output_filename" ] || fail 'result snapshot did not contain ComfyUI output filename'
encoded_filename=$(urlencode "$output_filename")
encoded_subfolder=$(urlencode "$output_subfolder")
encoded_type=$(urlencode "$output_type")
view_file="$TMP_DIR/comfy-view.bin"
if request "$view_file" "$COMFYUI_ORIGIN/view?filename=$encoded_filename&subfolder=$encoded_subfolder&type=$encoded_type"; then
  :
else
  request_rc=$?
  require_response "$request_rc" 'ComfyUI /view'
fi
[ -s "$view_file" ] || fail 'ComfyUI /view returned empty output'

result_asset_file="$TMP_DIR/generated-asset.bin"
encoded_result_asset_id=$(urlencode "$result_asset_id")
if request "$result_asset_file" "$BUSINESS_API_ORIGIN/api/assets/$encoded_result_asset_id/content"; then
  :
else
  request_rc=$?
  require_response "$request_rc" 'generated asset content'
fi
[ -s "$result_asset_file" ] || fail 'generated asset content was empty'

printf 'PASS: task=%s prompt_id=%s results=%s generated_asset=%s\n' "$TASK_ID" "$prompt_id" "$result_count" "$result_asset_id"
