#!/bin/sh
# RAT's own project check (`/check tools/check.sh`): lint, the bun tests, and every pytest file in parallel parts.
# Fails when a part fails, and prints the failing tests last: RAT keeps only the last 30 lines and names them from there.
cd "$(dirname "$0")/.." || exit 1
out=$(mktemp -d) || exit 1
trap 'rm -rf "$out"' EXIT

# On a Mac, /usr/bin/git is a launcher that takes twice as long to start as the git behind it, and the slow tests start
# git hundreds of times.
mkdir "$out/.bin"
git=$(xcrun -f git 2>/dev/null) && ln -s "$git" "$out/.bin/git"
export PATH="$out/.bin:$PATH"

# Before pytest, not beside it: some of the bun tests have time limits that a busy computer breaks.
bun run lint >"$out/lint" 2>&1 &
bun run test >"$out/bun" 2>&1
bun=$?
wait $!
lint=$?

# The parts, one per line. The slow files start first, each alone, the slowest in halves; then the others by size, so the
# last parts are short.
slow="proof tree_parallel turn_flow leaf_space space_env firstrun_r9 tree"
parts() {
  for name in $slow; do
    file=tests/test_$name.py
    [ -f "$file" ] || continue
    case $name in
      proof) echo "$file -k the"; echo "$file -k 'not the'" ;;
      tree_parallel) echo "$file -k step"; echo "$file -k 'not step'" ;;
      *) echo "$file" ;;
    esac
  done
  ls -S tests/test_*.py | grep -vE "/test_($(echo $slow | tr ' ' '|'))\.py" | paste -d' ' - - - - - - - - - - - -
}
parts | xargs -L 1 -P 6 sh -c 'uv run --no-sync python -m pytest -q --color=no -p no:cacheprovider "$@" >"$0/part.$$" 2>&1
  code=$?; [ $code -le 1 ] || touch "$0/.died"; exit $code' "$out"
pytest=$?
set -- "$out"/part.*

# A test that waits for something can fail on a busy computer. One to five failed tests are tried once more, alone.
again=$out/.again
sed -nE '/^(FAILED|ERROR) tests\//{s/^[A-Z]+ //; s/ - .*//; p;}' "$@" >"$again"
if [ $pytest != 0 ] && [ ! -e "$out/.died" ] && [ -s "$again" ] && [ "$(wc -l <"$again")" -le 5 ]; then
  uv run --no-sync python -m pytest -q --color=no -p no:cacheprovider "@$again" >"$out/second" 2>&1
  code=$?
  if [ $code -le 1 ]; then
    pytest=$code
    set -- "$out/second"
  fi
fi

# Colour codes would hide the FAILED lines from the summary below and from RAT, which names the failures.
cat "$out"/*
sed -nE 's/^ *not ok [0-9]+ - /FAILED /; s/^.*: error TS/FAILED &/; /^(FAILED|ERROR):? /p' "$out/lint" "$out/bun" "$@"
if [ "$1" = "$out/second" ]; then
  while read -r name; do
    grep -qF " $name" "$out/second" || echo "passed on a second try: $name"
  done <"$again"
fi
[ "$lint$bun$pytest" = 000 ]
