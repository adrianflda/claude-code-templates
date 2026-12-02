# Contract-owned fixture ($MIXED probe). Only the second run in a $QK_T hangs. Do not edit.
n=$(cat "$QK_T/count" 2>/dev/null || echo 0); n=$((n + 1)); echo "$n" > "$QK_T/count"
if [ "$n" = 2 ]; then exec sleep 30; fi
exit 0
