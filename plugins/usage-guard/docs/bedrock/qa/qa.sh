#!/usr/bin/env bash
# usage-guard Bedrock QA probe: spec section 6, command line only, temporary HOME.
# Run from the worktree root: bash plugins/usage-guard/docs/bedrock/qa/qa.sh
# Exits 0 only if every step passes. Never touches the real ~/.claude, ~/.claude-work or ~/.aws.
set -u
# Clean process env (spec: "the process env is clean apart from USAGE_GUARD_*"): re-exec with only PATH/TMPDIR/QA_*.
if [ -z "${QA_CLEAN:-}" ]; then
  exec env -i QA_CLEAN=1 PATH="$PATH" TMPDIR="${TMPDIR:-/tmp}" LANG=C.UTF-8 ${QA_KEEP:+QA_KEEP=$QA_KEEP} ${QA_DEBUG:+QA_DEBUG=$QA_DEBUG} bash "$0" "$@"
fi
R=$(git rev-parse --show-toplevel 2>/dev/null) || R=$(pwd)
S=$R/plugins/usage-guard/scripts
T=$(mktemp -d "${TMPDIR:-/tmp}/ugqa.XXXXXX")
trap '[ -n "${QA_KEEP:-}" ] || rm -rf "$T"' EXIT
[ -z "${QA_KEEP:-}" ] || echo "T=$T"
export HOME=$T/home USAGE_GUARD_NOW=2026-12-01T00:00:00Z USAGE_GUARD_PRICES=$T/prices.json
unset CLAUDE_CONFIG_DIR AWS_PROFILE
CFG=$T/home/.claude; WORK=$T/home/.claude-work
mkdir -p "$CFG/projects/p" "$WORK/projects/p" "$T/baseline" "$T/bin" "$T/scratch"
FAILS=0
pass() { echo "PASS $1"; }
fail() { echo "FAIL $1: $2"; FAILS=$((FAILS+1)); }
has() { grep -qF -- "$2" <<<"$1"; }      # has "$text" "$needle"
chk() { # chk id text needle...
  local id=$1 txt=$2; shift 2; local n
  for n in "$@"; do has "$txt" "$n" || { fail "$id" "missing: $n"; return 1; }; done
  pass "$id"
}
sha() { shasum -a 256 "$@" | awk '{print $1}'; }

# ---- QA-0 setup ----
python3 -I - "$T" "$CFG" "$WORK" <<'PY'
import json, sys, os
T, CFG, WORK = sys.argv[1:4]
def model(i,c5,c1,cr,o): return {"verified": False, "input": i, "cache_write_5m": c5, "cache_write_1h": c1, "cache_read": cr, "output": o}
prices = {"schema":1,"as_of":"2026-01-01","source":"test","models":{
 "claude-fable-5-2":model(8,10,16,.8,40),"claude-opus-5-5":model(4,5,8,.4,20),
 "claude-sonnet-5-5":model(2,2.5,4,.2,10),"claude-sonnet-5":model(3,3.75,6,.3,15),
 "claude-haiku-5-5":model(1,1.25,2,.1,5)},
 "routing":{"main_preferred":"us.anthropic.claude-fable-5-2","main_fallback":"us.anthropic.claude-opus-5-5",
  "subagent":"us.anthropic.claude-sonnet-5-5","haiku":"us.anthropic.claude-haiku-5-5"}}
alt = {"schema":1,"as_of":"2026-02-02","source":"test-alt","models":{
 "claude-opus-5-5":model(10,12.5,20,1,50),"claude-opus-4-8":model(5,6.25,10,.5,25),
 "claude-sonnet-4-6":model(3,3.75,6,.3,15),"claude-haiku-4-5":model(1,1.25,2,.1,5)},
 "routing":{"main_preferred":"us.anthropic.claude-fable-5-1","main_fallback":"eu.anthropic.claude-opus-4-8",
  "subagent":"global.anthropic.claude-sonnet-4-6","haiku":"us.anthropic.claude-haiku-4-5-20251001-v1:0"}}
bad = json.loads(json.dumps(prices)); bad["models"]["claude-fable-5-2"]["input"] = -1
os.makedirs(T+"/scratch", exist_ok=True)
for p, d in ((T+"/prices.json",prices),(T+"/prices-alt.json",alt),(T+"/scratch/bad-prices.json",bad)):
    json.dump(d, open(p,"w"))
json.dump({"model":"fable","env":{"CLAUDE_CODE_USE_BEDROCK":"1","DISABLE_PROMPT_CACHING":"1",
  "CLAUDE_CODE_SUBAGENT_MODEL":"opus","ANTHROPIC_DEFAULT_HAIKU_MODEL":"us.anthropic.claude-haiku-4-5-20251001-v1:0",
  "AWS_PROFILE":"PROFILE-SENTINEL-1"},"theme":"dark"}, open(CFG+"/settings.json","w"))
json.dump({"model":"opus","env":{"CLAUDE_CODE_USE_BEDROCK":"1"}}, open(WORK+"/settings.json","w"))
n = [0]
def line(model_, ts, i, cc, cr, o, req=None, sub=False, rid=None):
    n[0] += 1
    u = {"input_tokens":i,"cache_creation_input_tokens":cc,"cache_read_input_tokens":cr,"output_tokens":o}
    if cc: u["cache_creation"] = {"ephemeral_5m_input_tokens":cc,"ephemeral_1h_input_tokens":0}
    return json.dumps({"type":"assistant","timestamp":ts,"sessionId":"s1","requestId":rid or "req-%d"%n[0],
      "isSidechain":sub,"requestedModel":req or model_,"message":{"model":model_,"usage":u}})
O, S5, F = "claude-opus-5-5", "claude-sonnet-5-5", "claude-fable-5-2"
before = [line(O,"2026-11-03T12:00:00.000Z",10000,0,0,500) for _ in range(4)]
after = [line(O,"2026-11-17T12:00:00.000Z",100,900,9000,500) for _ in range(4)]
late = [line(S5,"2026-11-30T12:00:00.000Z",1000,0,0,500,req=F) for _ in range(3)] + \
       [line(O,"2026-11-30T12:00:00.000Z",1000,0,0,500,sub=True) for _ in range(2)] + ['{"type":"assistant","timest']
work = [line(S5,"2026-11-18T12:00:00.000Z",1000,0,0,500) for _ in range(2)] + [after[0]]
for p, ls in ((CFG+"/projects/p/before.jsonl",before),(CFG+"/projects/p/after.jsonl",after),
              (CFG+"/projects/p/late.jsonl",late),(WORK+"/projects/p/work.jsonl",work)):
    open(p,"w").write("\n".join(ls)+"\n")
PY
cat > "$T/bin/aws" <<STUB
#!/bin/sh
echo "\$@" >> "$T/aws-calls.log"; exit 1
STUB
sed "s#aws-calls#curl-calls#" "$T/bin/aws" > "$T/bin/curl"; chmod +x "$T/bin/aws" "$T/bin/curl"
export PATH=$T/bin:$PATH
MB=$(cd "$R" && git merge-base HEAD main 2>/dev/null || true)
[ -n "$MB" ] && git -C "$R" archive "$MB" plugins/usage-guard | tar -x -C "$T/baseline"
sleep 1; touch "$T/stamp"; sleep 1
H0=$(sha "$CFG/settings.json" "$WORK/settings.json" "$CFG"/projects/p/*.jsonl "$WORK"/projects/p/*.jsonl "$T/prices.json" "$T/prices-alt.json")
cp "$CFG/settings.json" "$T/scratch/settings.orig"

DOC() { python3 -I "$S/doctor.py" --config-dir "$CFG" --cwd "$T" --days 30 2>&1; }
APPLY_ARGS=(--config-dir "$CFG" --fix cache,main-model,subagent-model,haiku-model,autocompact \
  --main-model us.anthropic.claude-opus-5-5 --subagent-model us.anthropic.claude-sonnet-5-5 --haiku-model us.anthropic.claude-haiku-5-5)

# ---- QA-1 doctor (detection, cache saving, swap, rows) ----
out1=$(DOC); rc=$?
[ -z "${QA_DEBUG:-}" ] || { echo "$out1"; }
chk QA-1 "$out1" "INFO bedrock" "WARN bedrock-cache" 'saving: $0.1368 over 30 days ($0.0046/day)' \
  "WARN bedrock-main-model" "requested claude-fable-5-2, served claude-sonnet-5-5 (3 of 3 calls, preferred claude-fable-5-2)" \
  "WARN bedrock-subagent-model" 'saving: $0.0140 over 30 days ($0.0005/day)' "risk: low" \
  "WARN bedrock-small-model" "saving: none claimed" "INFO bedrock-transcripts" "skipped 1 malformed line(s)" \
  "prices unverified (as_of 2026-01-01" "WARN bedrock-autocompact" "risk: low - earlier compaction loses detail from long sessions"
[ "$rc" = 1 ] || fail QA-1-exit "expected exit 1, got $rc"
has "$out1" PROFILE-SENTINEL-1 && fail QA-1-sentinel "AWS profile sentinel leaked"
grep -E '^(WARN|INFO|PASS) +autocompact' <<<"$out1" >/dev/null && fail QA-1-autocompact-name "old autocompact row present"
has "$out1" 200000 && fail INV-23-hint "doctor output contains 200000"

# ---- QA-1a alternate prices ----
outa=$(USAGE_GUARD_PRICES=$T/prices-alt.json DOC)
chk QA-1a "$outa" 'saving: $0.3312 over 30 days ($0.0110/day)' "(3 unpriced call(s) excluded)" \
  "--main-model eu.anthropic.claude-opus-4-8" "preferred claude-fable-5-1" \
  'saving: $0.0490 over 30 days ($0.0016/day)' "--subagent-model global.anthropic.claude-sonnet-4-6" \
  "as_of 2026-02-02" "$T/prices-alt.json"
grep -E '^PASS +bedrock-small-model' <<<"$outa" >/dev/null || fail QA-1a-small "small-model row not PASS with alt prices"

[ -z "${QA_DEBUG:-}" ] || { echo "$outa"; }
# ---- QA-1b broken price file ----
outb=$(USAGE_GUARD_PRICES=$T/scratch/bad-prices.json DOC)
chk QA-1b "$outb" "WARN bedrock-prices" "not estimable (price file unusable)"
has "$outb" "--main-model us.anthropic.claude-sonnet-5-5" && fail QA-1b-sonnet "sonnet suggested as main model"

# ---- read-only invariant after doctor ----
[ "$(sha "$CFG/settings.json" "$WORK/settings.json" "$CFG"/projects/p/*.jsonl "$WORK"/projects/p/*.jsonl "$T/prices.json" "$T/prices-alt.json")" = "$H0" ] \
  && [ -z "$(find "$T/home" -newer "$T/stamp" -type f)" ] && pass INV-5-doctor || fail INV-5-doctor "doctor changed files"

# ---- QA-2 dry run ----
out2=$(python3 -I "$S/apply.py" "${APPLY_ARGS[@]}" 2>&1); rc=$?
[ "$rc" = 3 ] || fail QA-2-exit "expected exit 3, got $rc"
[ "$(sha "$CFG/settings.json")" = "$(sha "$T/scratch/settings.orig")" ] || fail QA-2-unchanged "dry run changed settings"
[ "$(grep -c -E 'DISABLE_PROMPT_CACHING|\bmodel\b|SUBAGENT_MODEL|HAIKU_MODEL|AUTO_COMPACT' <<<"$out2")" -ge 5 ] \
  && has "$out2" 300000 && pass QA-2 || fail QA-2 "five planned changes with 300000 not shown"
[ -z "$(ls "$CFG"/settings.json.*.bak 2>/dev/null)" ] || fail QA-2-bak "dry run made a backup"

# ---- QA-3 guards ----
g=1
for extra in "--main-model sonnet" "--main-model opusplan" "--haiku-model us.anthropic.claude-sonnet-5-5"; do
  python3 -I "$S/apply.py" "${APPLY_ARGS[@]}" $extra --apply >/dev/null 2>&1; rc=$?
  [ "$rc" = 2 ] || { fail QA-3 "'$extra' exit $rc, expected 2"; g=0; }
done
for w in 50000 1000001; do
  python3 -I "$S/apply.py" --config-dir "$CFG" --fix autocompact --autocompact-window $w --apply >/dev/null 2>&1; rc=$?
  [ "$rc" = 2 ] || { fail QA-3 "autocompact-window $w exit $rc, expected 2"; g=0; }
done
[ "$(sha "$CFG/settings.json")" = "$(sha "$T/scratch/settings.orig")" ] || { fail QA-3 "guard refusal changed settings"; g=0; }
[ $g = 1 ] && pass QA-3

# ---- QA-4 apply ----
python3 -I "$S/apply.py" "${APPLY_ARGS[@]}" --apply >"$T/scratch/apply1.out" 2>&1; rc=$?
[ "$rc" = 0 ] || fail QA-4-exit "apply exit $rc"
python3 -I - "$CFG/settings.json" <<'PY' && pass QA-4 || fail QA-4 "settings after apply wrong"
import json, sys
d = json.load(open(sys.argv[1])); e = d["env"]
assert d["model"] == "us.anthropic.claude-opus-5-5", d
assert "DISABLE_PROMPT_CACHING" not in e
assert e["CLAUDE_CODE_SUBAGENT_MODEL"] == "us.anthropic.claude-sonnet-5-5"
assert e["ANTHROPIC_DEFAULT_HAIKU_MODEL"] == "us.anthropic.claude-haiku-5-5"
assert str(e["CLAUDE_CODE_AUTO_COMPACT_WINDOW"]) == "300000", e
assert d["theme"] == "dark"
PY
baks=("$CFG"/settings.json.*.bak)
if [ ${#baks[@]} = 1 ] && [ -f "${baks[0]}" ] && cmp -s "${baks[0]}" "$T/scratch/settings.orig"; then pass INV-7-backup
else fail INV-7-backup "expected exactly one backup equal to the original, got ${#baks[@]}"; fi
[ -f "$CFG/usage-guard-bedrock-revert.json" ] && pass QA-4-revert-record || fail QA-4-revert-record "no revert record"
cp "$CFG/settings.json" "$T/scratch/settings.applied"
out4b=$(python3 -I "$S/apply.py" "${APPLY_ARGS[@]}" --apply 2>&1)
baks=("$CFG"/settings.json.*.bak)
has "$out4b" "0 change(s)" && [ ${#baks[@]} = 1 ] && cmp -s "$CFG/settings.json" "$T/scratch/settings.applied" \
  && pass INV-8-rerun || fail INV-8-rerun "second apply not a no-op"
for k in CLAUDE_CODE_MAX_OUTPUT_TOKENS MAX_THINKING_TOKENS alwaysThinkingEnabled; do has "$(cat "$CFG/settings.json")" "$k" && fail INV-13 "$k written"; done

# ---- QA-5 doctor after fix ----
out5=$(DOC)
grep -E '^WARN +bedrock-' <<<"$out5" >/dev/null && fail QA-5 "bedrock WARN remains: $(grep -E '^WARN +bedrock-' <<<"$out5" | head -2 | tr '\n' ' ')"
miss=""; for r in bedrock-cache bedrock-main-model bedrock-subagent-model bedrock-small-model bedrock-autocompact; do
  grep -E "^PASS +$r" <<<"$out5" >/dev/null || miss="$miss $r"; done
[ -z "$miss" ] && ! grep -E '^WARN +bedrock-' <<<"$out5" >/dev/null && pass QA-5 || fail QA-5 "not PASS:$miss"

# ---- QA-6 report windows ----
out6=$(python3 -I "$S/report.py" --bedrock --config-dir "$CFG" --config-dir "$WORK" --before 2026-11-01..2026-11-08 --after 2026-11-15..2026-11-22 2>&1)
chk QA-6 "$out6" "0.0%" '$0.2000' '$0.0500' "85.7%" '$0.0880' '$0.0147' "+85.7 pp" '-$0.1120' '-$0.0353' \
  "prices unverified" "$T/prices.json" "skipped 1 malformed line(s)"
# ---- QA-7 swaps ----
out7=$(python3 -I "$S/report.py" --bedrock --config-dir "$CFG" --config-dir "$WORK" --days 30 2>&1)
chk QA-7 "$out7" "model swaps" "claude-fable-5-2" "claude-sonnet-5-5" "23.1%"
# determinism (INV-19)
out7b=$(python3 -I "$S/report.py" --bedrock --config-dir "$CFG" --config-dir "$WORK" --days 30 2>&1)
[ "$out7" = "$out7b" ] && pass INV-19 || fail INV-19 "report not deterministic"

# ---- QA-8 revert ----
python3 -I "$S/apply.py" --config-dir "$CFG" --revert >"$T/scratch/rev1.out" 2>&1; rc=$?
if [ "$rc" = 0 ] && cmp -s "$CFG/settings.json" "$T/scratch/settings.orig"; then pass QA-8-revert-identical
elif [ "$rc" = 0 ] && python3 -I -c 'import json,sys;sys.exit(json.load(open(sys.argv[1]))!=json.load(open(sys.argv[2])))' "$CFG/settings.json" "$T/scratch/settings.orig"; then
  pass QA-8-revert-json-equal
else fail QA-8-revert "exit $rc or settings differ from original"; fi
# note: contract (QA-8, INV-11) requires JSON-equality only; reformatting by the applier is not a failure.
out8=$(python3 -I "$S/apply.py" --config-dir "$CFG" --revert 2>&1); rc=$?
{ [ "$rc" = 0 ] && has "$out8" "nothing to revert"; } && pass QA-8-second || fail QA-8-second "exit $rc: $out8"
# variant: apply, hand edit model, revert
python3 -I "$S/apply.py" "${APPLY_ARGS[@]}" --apply >/dev/null 2>&1
python3 -I - "$CFG/settings.json" <<'PY'
import json, sys
d = json.load(open(sys.argv[1])); d["model"] = "us.anthropic.claude-opus-5-5-hand"; json.dump(d, open(sys.argv[1], "w"))
PY
out8v=$(python3 -I "$S/apply.py" --config-dir "$CFG" --revert 2>&1)
{ has "$out8v" "left alone" && grep -q 'opus-5-5-hand' "$CFG/settings.json"; } && pass QA-8-variant || fail QA-8-variant "hand edit not left alone"

# ---- fuzz of main model (INV-12) ----
fz=1
for m in haiku sonnet opusplan sonnet-5-5 us.anthropic.claude-sonnet-5-5 us.anthropic.claude-haiku-5-5 \
   arn:aws:bedrock:us-east-1:123456789012:inference-profile/us.anthropic.claude-sonnet-5-5; do
  python3 -I "$S/apply.py" --config-dir "$CFG" --fix main-model --main-model "$m" --apply >/dev/null 2>&1; rc=$?
  [ "$rc" = 2 ] || { fail INV-12 "main-model '$m' exit $rc, expected 2"; fz=0; }
done
[ $fz = 1 ] && pass INV-12

# ---- INV-1/2 stubs, QA-11 write set ----
[ ! -e "$T/aws-calls.log" ] && [ ! -e "$T/curl-calls.log" ] && pass INV-2 || fail INV-2 "aws/curl stub invoked"
extra=$(find "$CFG" "$WORK" -newer "$T/stamp" -type f ! -name settings.json ! -name 'settings.json.*.bak' ! -name usage-guard-bedrock-revert.json)
[ -z "$extra" ] && pass QA-11 || fail QA-11 "unexpected writes: $extra"

# ---- QA-9 non-Bedrock parity vs baseline ----
if [ -d "$T/baseline/plugins/usage-guard/scripts" ]; then
  PH=$T/scratch/plainhome; mkdir -p "$PH"; cp -R "$CFG" "$PH/.claude"
  rm -f "$PH"/.claude/settings.json.*.bak "$PH/.claude/usage-guard-bedrock-revert.json"
  python3 -I - "$PH/.claude/settings.json" <<'PY'
import json, sys
d = json.load(open(sys.argv[1])); d.get("env", {}).pop("CLAUDE_CODE_USE_BEDROCK", None); json.dump(d, open(sys.argv[1], "w"))
PY
  B=$T/baseline/plugins/usage-guard/scripts; par=1
  for tool in "doctor.py --cwd $T" "report.py --days 30" "apply.py --autocompact 200000"; do
    # script locations differ between baseline and worktree (the applier prints its own path): normalize them
    nb=$(HOME=$PH python3 -I "$B/${tool%% *}" ${tool#* } 2>&1; echo "rc=$?"); nb=${nb//"$B"/SCRIPTS}
    nn=$(HOME=$PH python3 -I "$S/${tool%% *}" ${tool#* } 2>&1; echo "rc=$?"); nn=${nn//"$S"/SCRIPTS}
    nc=$(HOME=$PH python3 -I "$S/${tool%% *}" ${tool#* } --config-dir "$PH/.claude" 2>&1; echo "rc=$?"); nc=${nc//"$S"/SCRIPTS}
    # the baseline has no --config-dir; both read the same default dir, so its output is the reference for both
    for pair in nn nc; do
      [ "$nb" = "${!pair}" ] || { fail QA-9 "${tool%% *} ($pair) differs from baseline"; par=0
        [ -z "${QA_DEBUG:-}" ] || { echo "$nb" >"$T/scratch/d1"; echo "${!pair}" >"$T/scratch/d2"; diff "$T/scratch/d1" "$T/scratch/d2" | head -10; }; }
    done
  done
  [ $par = 1 ] && pass QA-9
else
  fail QA-9 "no baseline (git merge-base with main unavailable)"
fi

echo "---"; [ $FAILS = 0 ] && echo "ALL PASS" || echo "$FAILS FAILED"
[ $FAILS = 0 ]
