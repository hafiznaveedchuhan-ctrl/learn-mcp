#!/usr/bin/env bash
# Step 17: checks the boundaries in ARCHITECTURE.md (R1 to R7; R7 since step 20) on every change.
# Run from the step folder: npm run check:architecture (CI runs it too).
#
# What it CAN'T catch (it matches text, it doesn't understand the code): a
# driver loaded under another name or through a re-export in a second file, a
# secret read with a computed name (env[name]), an alias such as
# `const open = withDb`, and any mistake made inside an allowed file. Tests and
# a human look at diffs touching the allowed files cover those.
#
# Fails closed: a missing folder, no files to check, or a grep error is a
# failure, never a silent pass. Comment lines (// and *) are ignored, so a
# comment that mentions a rule doesn't break it.
set -euo pipefail

cd "$(dirname "$0")/.."
for dir in src widgets/src; do
  if [ ! -d "$dir" ]; then echo "check-architecture: $dir not found (run from the step folder)"; exit 2; fi
done
if [ -z "$(find src -name '*.ts' | head -n 1)" ]; then echo "check-architecture: no .ts files in src"; exit 2; fi

failures=0

# check RULE "pattern" "dir" "allowed files (space separated)" "what is wrong"
check() {
  local rule="$1" pattern="$2" dir="$3" allowed="$4" message="$5"
  local hits status=0
  hits=$(grep -rnE --include='*.ts' --include='*.tsx' "$pattern" "$dir") || status=$?
  if [ "$status" -gt 1 ]; then echo "check-architecture: grep failed for $rule"; exit 2; fi
  [ -z "$hits" ] && return 0
  while IFS= read -r hit; do
    local file="${hit%%:*}" rest="${hit#*:}"
    local line="${rest%%:*}" code="${rest#*:}"
    # Skip comment lines.
    if printf '%s' "$code" | grep -qE '^[[:space:]]*(//|\*|/\*)'; then continue; fi
    local ok=0
    for a in $allowed; do [ "$file" = "$a" ] && ok=1; done
    if [ "$ok" -eq 0 ]; then
      echo "$rule violated: $file:$line: $message"
      echo "    $(printf '%s' "$code" | sed -E 's/^[[:space:]]+//' | cut -c1-140)"
      failures=$((failures + 1))
    fi
  done <<< "$hits"
}

check R1 "from [\"']pg[\"']|require\\([\"']pg[\"']\\)" src "src/db.ts" \
  "only src/db.ts may import the database driver (pg); use forTenant() from src/tenant.ts"
check R1 "\\bwithDb\\(" src "src/db.ts src/tenant.ts" \
  "only src/tenant.ts may call withDb(); tools reach the database through forTenant()"
check R2 "[\"'\`](BEGIN|COMMIT|ROLLBACK)[\"'\`;]|set_config\\(" src "src/tenant.ts" \
  "only src/tenant.ts may open or end a transaction or set the tenant"
check R3 "\\b(idFromName|getByName|idFromString|newUniqueId)\\(" src "src/user-state-client.ts" \
  "only src/user-state-client.ts may name a Durable Object (from the verified context)"
check R4 "\\b(BETTER_AUTH_SECRET|REQUEST_STATE_KEY)\\b" src "src/auth.ts src/auth-instance.ts src/confirm.ts" \
  "only the auth and confirmation modules may read these secrets"
check R7 "\\b(STRIPE_SECRET_KEY|STRIPE_WEBHOOK_SECRET)\\b" src "src/billing.ts" \
  "only src/billing.ts may read the Stripe secrets"
check R5 "import[^;]*\\btracing\\b[^;]*from [\"']cloudflare:workers[\"']|\\.tracing\\." src "src/tracing.ts" \
  "use the helpers in src/tracing.ts instead of the tracing API"
check R6 "\\b(innerHTML|outerHTML|insertAdjacentHTML|dangerouslySetInnerHTML)\\b|\\beval\\(|new Function\\(" widgets/src "" \
  "widgets must not write raw HTML or run strings as code"

if [ "$failures" -gt 0 ]; then
  echo "check-architecture: $failures violation(s). See ARCHITECTURE.md; change a rule in its own commit, never with the code it governs."
  exit 1
fi
echo "check-architecture: R1 to R7 hold."
