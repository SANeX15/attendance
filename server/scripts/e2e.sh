#!/usr/bin/env bash
set -euo pipefail

BASE_URL="${BASE_URL:-http://localhost:3000}"

ADMIN_EMAIL="${ADMIN_EMAIL:-admin@sanex.local}"
TEACHER_EMAIL="${TEACHER_EMAIL:-teacher@sanex.local}"
STUDENT1_EMAIL="${STUDENT1_EMAIL:-student1@sanex.local}"
STUDENT2_EMAIL="${STUDENT2_EMAIL:-student2@sanex.local}"

ADMIN_PASSWORD="${ADMIN_PASSWORD:-${SEED_PASSWORD:-}}"
TEACHER_PASSWORD="${TEACHER_PASSWORD:-${SEED_PASSWORD:-}}"
STUDENT1_PASSWORD="${STUDENT1_PASSWORD:-${SEED_PASSWORD:-}}"
STUDENT2_PASSWORD="${STUDENT2_PASSWORD:-${SEED_PASSWORD:-}}"

if [[ -z "$ADMIN_PASSWORD" || -z "$TEACHER_PASSWORD" || -z "$STUDENT1_PASSWORD" || -z "$STUDENT2_PASSWORD" ]]; then
  echo "FAIL: Set ADMIN_PASSWORD, TEACHER_PASSWORD, STUDENT1_PASSWORD, STUDENT2_PASSWORD (or SEED_PASSWORD) env vars." >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SERVER_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

TMP_DIR="$(mktemp -d)"
cleanup() {
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT

ADMIN_JAR="$TMP_DIR/admin.cookies"
TEACHER_JAR="$TMP_DIR/teacher.cookies"
STUDENT1_JAR="$TMP_DIR/student1.cookies"
STUDENT2_JAR="$TMP_DIR/student2.cookies"

PASS_COUNT=0
FAIL_COUNT=0

pass() {
  PASS_COUNT=$((PASS_COUNT + 1))
  echo "PASS: $1"
}

fail() {
  FAIL_COUNT=$((FAIL_COUNT + 1))
  echo "FAIL: $1"
  exit 1
}

json_get() {
  local expr="$1"
  node -e "const d = JSON.parse(require('fs').readFileSync(0,'utf8')); const v = ($expr); if (v === undefined || v === null) process.exit(1); process.stdout.write(String(v));"
}

http_req() {
  local method="$1"
  local url="$2"
  local cookie_jar="$3"
  local body="${4:-}"
  local out_file="$TMP_DIR/resp.body"

  local code
  if [[ -n "$body" ]]; then
    code=$(curl -sS -o "$out_file" -w "%{http_code}" \
      -X "$method" \
      -b "$cookie_jar" -c "$cookie_jar" \
      -H "Content-Type: application/json" \
      -d "$body" \
      "$url")
  else
    code=$(curl -sS -o "$out_file" -w "%{http_code}" \
      -X "$method" \
      -b "$cookie_jar" -c "$cookie_jar" \
      "$url")
  fi
  echo "$code"
}

# Step 1: Teacher logs in, creates class "Test" in R101, enrolls student1
code=$(http_req POST "$BASE_URL/api/auth/login" "$TEACHER_JAR" \
  "{\"email\":\"$TEACHER_EMAIL\",\"password\":\"$TEACHER_PASSWORD\"}")
[[ "$code" == "200" ]] || fail "1a. Teacher login (HTTP $code: $(cat "$TMP_DIR/resp.body"))"

code=$(http_req POST "$BASE_URL/api/classes" "$TEACHER_JAR" \
  '{"name":"Test","roomId":"R101"}')
[[ "$code" == "201" ]] || fail "1b. Create class Test in R101 (HTTP $code: $(cat "$TMP_DIR/resp.body"))"
CLASS_ID=$(json_get 'd.class.id' < "$TMP_DIR/resp.body")

code=$(http_req POST "$BASE_URL/api/classes/$CLASS_ID/enrollments" "$TEACHER_JAR" \
  "{\"email\":\"$STUDENT1_EMAIL\"}")
[[ "$code" == "201" ]] || fail "1c. Enroll student1 (HTTP $code: $(cat "$TMP_DIR/resp.body"))"
pass "1. Teacher logged in, created class Test (id=$CLASS_ID) in R101, enrolled $STUDENT1_EMAIL"

# Step 2: student1 logs in, gets live token via print-token.js --once, scans, submits location
code=$(http_req POST "$BASE_URL/api/auth/login" "$STUDENT1_JAR" \
  "{\"email\":\"$STUDENT1_EMAIL\",\"password\":\"$STUDENT1_PASSWORD\"}")
[[ "$code" == "200" ]] || fail "2a. student1 login (HTTP $code)"

TOKEN_OUT=$(node "$SERVER_DIR/scripts/print-token.js" --once)
PAYLOAD=$(printf '%s' "$TOKEN_OUT" | grep -oE '[0-9A-Z]{12}:[A-Za-z0-9_-]+' | head -n 1)
[[ -n "$PAYLOAD" ]] || fail "2b. Extract live payload from print-token.js ($TOKEN_OUT)"

code=$(http_req POST "$BASE_URL/api/attendance/scan" "$STUDENT1_JAR" \
  "{\"classId\":$CLASS_ID,\"payload\":\"$PAYLOAD\"}")
[[ "$code" == "201" ]] || fail "2c. student1 /scan (HTTP $code: $(cat "$TMP_DIR/resp.body"))"
ATTEMPT_ID=$(json_get 'd.attemptId' < "$TMP_DIR/resp.body")

code=$(http_req POST "$BASE_URL/api/attendance/$ATTEMPT_ID/location" "$STUDENT1_JAR" \
  '{"lat":12.9716,"lng":77.5946,"accuracy":15}')
[[ "$code" == "201" ]] || fail "2d. student1 /location (HTTP $code: $(cat "$TMP_DIR/resp.body"))"
RECEIPT=$(cat "$TMP_DIR/resp.body")
pass "2. student1 scanned & verified attendance -> receipt: $RECEIPT"

# Step 3: Repeat scan -> expect 409 at /scan (early duplicate check)
TOKEN_OUT=$(node "$SERVER_DIR/scripts/print-token.js" --once)
PAYLOAD=$(printf '%s' "$TOKEN_OUT" | grep -oE '[0-9A-Z]{12}:[A-Za-z0-9_-]+' | head -n 1)
code=$(http_req POST "$BASE_URL/api/attendance/scan" "$STUDENT1_JAR" \
  "{\"classId\":$CLASS_ID,\"payload\":\"$PAYLOAD\"}")
[[ "$code" == "409" ]] || fail "3. Expected 409 duplicate at /scan, got HTTP $code"
pass "3. Duplicate scan rejected with HTTP 409 at /scan"

# Step 4: Scan with garbage payload -> expect 400
code=$(http_req POST "$BASE_URL/api/attendance/scan" "$STUDENT1_JAR" \
  "{\"classId\":$CLASS_ID,\"payload\":\"GARBAGE_PAYLOAD\"}")
[[ "$code" == "400" ]] || fail "4. Expected 400 for garbage payload, got HTTP $code"
pass "4. Garbage payload rejected with HTTP 400"

# Step 5: student2 (not enrolled) scans -> expect 403
code=$(http_req POST "$BASE_URL/api/auth/login" "$STUDENT2_JAR" \
  "{\"email\":\"$STUDENT2_EMAIL\",\"password\":\"$STUDENT2_PASSWORD\"}")
[[ "$code" == "200" ]] || fail "5a. student2 login (HTTP $code)"

code=$(http_req POST "$BASE_URL/api/attendance/scan" "$STUDENT2_JAR" \
  "{\"classId\":$CLASS_ID,\"payload\":\"$PAYLOAD\"}")
[[ "$code" == "403" ]] || fail "5b. Expected 403 for unenrolled student2, got HTTP $code"
pass "5. Unenrolled student2 rejected with HTTP 403"

# Step 6: GET /history as student1 and GET CSV export as teacher
code=$(http_req GET "$BASE_URL/api/attendance/history" "$STUDENT1_JAR")
[[ "$code" == "200" ]] || fail "6a. student1 GET /history (HTTP $code)"
HIST_COUNT=$(json_get 'd.records.length' < "$TMP_DIR/resp.body")
[[ "$HIST_COUNT" -ge 1 ]] || fail "6b. Expected >=1 history record, got $HIST_COUNT"

code=$(http_req GET "$BASE_URL/api/classes/$CLASS_ID/attendance/export" "$TEACHER_JAR")
[[ "$code" == "200" ]] || fail "6c. teacher GET CSV export (HTTP $code)"
grep -q "$STUDENT1_EMAIL" "$TMP_DIR/resp.body" || fail "6d. CSV export missing $STUDENT1_EMAIL"
pass "6. student1 history ($HIST_COUNT record(s)) and teacher CSV export verified"

# Step 7: Admin PATCHes R101 coordinates for geofencing
code=$(http_req POST "$BASE_URL/api/auth/login" "$ADMIN_JAR" \
  "{\"email\":\"$ADMIN_EMAIL\",\"password\":\"$ADMIN_PASSWORD\"}")
[[ "$code" == "200" ]] || fail "7a. admin login (HTTP $code)"

code=$(http_req PATCH "$BASE_URL/api/rooms/R101" "$ADMIN_JAR" \
  '{"lat":18.45323345529318,"lng":73.82539012574526,"radius_m":100}')
[[ "$code" == "200" ]] || fail "7b. admin PATCH /api/rooms/R101 (HTTP $code: $(cat "$TMP_DIR/resp.body"))"
pass "7. Admin configured R101 geofence (lat=18.45323345529318, lng=73.82539012574526, radius_m=100)"

echo "NOTE: To test with geofencing enabled, restart the server with ENABLE_GEOFENCE=true (or --geofence) and rerun this script with matching coordinates."
echo "ALL E2E CHECKS PASSED ($PASS_COUNT/7)"
