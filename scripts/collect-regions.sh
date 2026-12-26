#!/usr/bin/env bash
# Retry only failed regions. Completed regions remain in this run's staging
# directory; callers validate the full set before replacing any snapshot.
collect_regions() {
  local query="$1"
  shift
  local pending=("$@") failed=() r target reason round delay
  for round in 1 2 3; do
    failed=()
    if [ "$round" -gt 1 ]; then
      delay=$((30 * (round - 1)))
      echo "Retrying ${#pending[@]} failed region(s) after $delay seconds"
      sleep "$delay"
    fi
    for r in "${pending[@]}"; do
      target="data/tmp/$r.json"
      echo "::group::region $r (attempt $round/3)"
      if node scripts/collect-permits.mjs "$query&region=$r" > "$target.tmp" 2> "$target.error"; then
        mv "$target.tmp" "$target"
        rm -f "$target.error"
        ls -la "$target"
      else
        # collect-permits emits only a fixed, credential-free reason.
        cat "$target.error" >&2
        reason=$(sed -n '1s/:.*//p' "$target.error")
        rm -f "$target.tmp"
        case "$reason" in
          government_key_missing|government_key_invalid|upstream_http_401|upstream_http_403)
            echo "::endgroup::"
            echo "::error::Government credential rejected; all existing snapshots preserved."
            return 1
            ;;
          upstream_http_429)
            # Daily quota exhausted: every further call is rejected until the
            # quota resets, so stop now instead of spending retries.
            echo "::endgroup::"
            echo "::error::Government API daily quota exhausted (HTTP 429); stopped without retries. All existing snapshots preserved."
            return 1
            ;;
        esac
        failed+=("$r")
        echo "::warning::Collection incomplete in $r (attempt $round/3); existing snapshots preserved."
      fi
      echo "::endgroup::"
      sleep 2
    done
    if [ "${#failed[@]}" -eq 0 ]; then return 0; fi
    pending=("${failed[@]}")
    # Only one remaining transient failure qualifies for a final attempt.
    if [ "$round" -eq 2 ]; then
      [ "${#pending[@]}" -eq 1 ] || break
      # reason is from the sole failed call in this round.
      case "$reason" in
        upstream_connection_failed|upstream_timeout|upstream_dns_failed) ;;
        *) break ;;
      esac
    fi
  done
  echo "::error::Government collection incomplete after $round attempts: ${pending[*]}; all existing snapshots preserved."
  return 1
}
