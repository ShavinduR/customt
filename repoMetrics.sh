#!/usr/bin/env bash
# Repository figures for the report: commits (total and by author), merged pull requests, and tests per file.
# Usage (repository root):  bash repoMetrics.sh [branch]      (default branch: main)
# Unit tests are counted by running them (node --test, no database needed); the E2E file needs MongoDB,
# so its tests are counted from the source (each top-level test(...) call).
set -euo pipefail
cd "$(dirname "$0")"
# Default: origin/main when it exists (run `git fetch` first for current figures), else main.
DEFAULT_BRANCH="main"
git rev-parse --verify -q origin/main >/dev/null && DEFAULT_BRANCH="origin/main"
BRANCH="${1:-${DEFAULT_BRANCH}}"

echo "== Commits on ${BRANCH}"
echo "total:      $(git rev-list --count "${BRANCH}")"
echo "non-merge:  $(git rev-list --count --no-merges "${BRANCH}")"
echo "merges:     $(git rev-list --count --merges "${BRANCH}")"
echo "first/last: $(git log "${BRANCH}" --reverse --format=%ad --date=short | head -1) / $(git log "${BRANCH}" -1 --format=%ad --date=short)"
echo "-- by author (all commits)"
git shortlog -sn "${BRANCH}"
echo "-- by author (non-merge commits)"
git shortlog -sn --no-merges "${BRANCH}"

echo
echo "== Merged pull requests"
repo="$(git remote get-url origin | sed -E 's#.*github.com[:/]##; s#\.git$##; s#^.*/git/##')"
if command -v gh >/dev/null 2>&1 && numbers="$(gh api "repos/${repo}/pulls?state=closed&per_page=100" --paginate --jq '.[] | select(.merged_at != null) | .number' 2>/dev/null | sort -n | tr '\n' ' ')" && [ -n "${numbers}" ]; then
  echo "source: GitHub API (${repo})"
else
  numbers="$(git log "${BRANCH}" --merges --format=%s | sed -nE 's/^Merge pull request #([0-9]+).*/\1/p' | sort -n | tr '\n' ' ')"
  echo "source: merge commits on ${BRANCH} (GitHub API not available; PRs merged without a merge commit are missed)"
fi
echo "count:   $(echo "${numbers}" | wc -w | tr -d ' ')"
echo "numbers: ${numbers}"

echo
echo "== Tests"
unit_total=0
echo "-- unit (backend/tests/*.test.js, counted by running them)"
for f in backend/tests/*.test.js; do
  n="$(cd backend && node --test "${f#backend/}" 2>/dev/null | sed -n 's/^# tests //p' | tail -1)"
  printf '%-45s %s\n' "${f}" "${n:-?}"
  unit_total=$((unit_total + ${n:-0}))
done
echo "-- E2E (counted from source: top-level test( calls)"
e2e_total=0
for f in backend/tests/e2e/*.e2e.js; do
  n="$(grep -c '^test(' "${f}")"
  printf '%-45s %s\n' "${f}" "${n}"
  e2e_total=$((e2e_total + n))
done
echo "unit: ${unit_total}   e2e: ${e2e_total}   total: $((unit_total + e2e_total))"
