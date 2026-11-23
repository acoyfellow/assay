#!/usr/bin/env bash
set -u
arm_dir="$1"
plan_dir="$2"
deps="${3:-}"
base=$(python3 -c "import json,sys;print(json.load(open(sys.argv[1]))['base'])" "$arm_dir/assay.json")
features="pause topup retry leaderboard"
clean=0
conflict=0
both_pass=0
broke=0
for copy in 1 2; do
  for a in $features; do
    for b in $features; do
      [ "$a" \< "$b" ] || continue
      dir=$(mktemp -d "${TMPDIR:-/tmp}/pair.XXXX")
      rmdir "$dir"
      git -C "$arm_dir/repo.git" worktree add -q --detach "$dir" "$base"
      git -C "$dir" -c core.hooksPath=/dev/null cherry-pick "seat/$a-$copy" >/dev/null 2>&1
      if git -C "$dir" -c core.hooksPath=/dev/null cherry-pick "seat/$b-$copy" >/dev/null 2>&1; then
        clean=$((clean + 1))
        test -n "$deps" && ln -s "$deps" "$dir/node_modules"
        ga=$(cd "$dir" && sh "$plan_dir/grade.sh" "$a" | head -1)
        gb=$(cd "$dir" && sh "$plan_dir/grade.sh" "$b" | head -1)
        case "$ga$gb" in
          pass*pass*) both_pass=$((both_pass + 1)); verdict="clean, both pass" ;;
          *) broke=$((broke + 1)); verdict="clean merge, BROKEN: $ga / $gb" ;;
        esac
      else
        git -C "$dir" cherry-pick --abort >/dev/null 2>&1
        conflict=$((conflict + 1))
        verdict="CONFLICT"
      fi
      echo "  copy$copy $a+$b: $verdict"
      git -C "$arm_dir/repo.git" worktree remove --force "$dir"
    done
  done
done
echo "SUMMARY pairs=$((clean + conflict)) conflict=$conflict clean=$clean clean_both_pass=$both_pass clean_but_broken=$broke"
