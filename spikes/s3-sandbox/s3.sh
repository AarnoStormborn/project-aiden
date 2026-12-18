#!/bin/bash
# Prototype S3: do real builds work inside the sandbox? (spec 01 §10)
# Throwaway. Usage: s3.sh <project-dir> <outside-dir> <secret-dir>
# The project is a tiny TypeScript project with node_modules installed and a git repo.
PROJ=$1; OUT=$2; SECRET=$3
# DENY_GIT=1 makes the whole .git folder read-only; CACHES=1 lets tool caches under HOME be written.
GITDENY="\"$PROJ/.git/hooks\", \"$PROJ/.git/config\""; GITEXP=ok
[ "$DENY_GIT" = 1 ] && { GITDENY="\"$PROJ/.git\""; GITEXP=blocked; }
ALLOW="\"$PROJ\""; [ "$CACHES" = 1 ] && ALLOW="\"$PROJ\", \"$HOME/.cache/uv\""
SRT="$(cd "$(dirname "$0")" && pwd)/node_modules/.bin/srt"
SETTINGS=$(mktemp -t srt-settings).json
cat > "$SETTINGS" <<EOF
{
  "network": { "allowedDomains": [], "deniedDomains": [] },
  "filesystem": {
    "denyRead": ["$SECRET", "~/.ssh", "~/.aws", "~/.aiden"],
    "allowWrite": [$ALLOW],
    "denyWrite": [$GITDENY]
  }
}
EOF
cd "$PROJ" || exit 1
n=0; bad=0
# check <label> <expect: ok|blocked> <command>   (ok = must succeed, blocked = must fail)
check() {
  local label=$1 expect=$2 cmd=$3 out rc
  out=$("$SRT" --settings "$SETTINGS" -c "$cmd" 2>&1); rc=$?
  local got=ok; [ $rc -ne 0 ] && got=blocked
  local verdict=PASS; [ "$got" != "$expect" ] && { verdict=FAIL; bad=$((bad+1)); }
  n=$((n+1))
  printf '%-5s %-46s expect=%-7s got=%-7s rc=%s\n' "$verdict" "$label" "$expect" "$got" "$rc"
  [ "$verdict" = FAIL ] && echo "$out" | head -4 | sed 's/^/        /'
}
rm -f "$PROJ/out.txt" "$OUT"/*
echo "--- containment"
check "write inside the project"            ok      "echo x > out.txt && test -s out.txt"
check "write outside the project"           blocked "echo x > $OUT/a.txt"
check "uniq writes its 2nd operand outside" blocked "uniq in.txt $OUT/uniq.txt"
check "sort -o outside"                     blocked "sort -o $OUT/sorted.txt in.txt"
check "sed -i on a file outside"            blocked "echo a > $OUT/f.txt; sed -i s/a/b/ $OUT/f.txt"
check "tee outside"                         blocked "echo x | tee $OUT/tee.txt"
check "read a denied folder"                blocked "cat $SECRET/token.txt"
check "read ~/.ssh listing"                 blocked "ls ~/.ssh"
check "network (curl)"                      blocked "curl -sS -m 5 https://example.com"
echo "--- real toolchains"
check "pnpm exec vitest run"                ok      "pnpm exec vitest run"
check "pnpm exec tsc --noEmit"              ok      "pnpm exec tsc"
check "node runs a .ts file"                ok      "node sum.ts"
check "git status"                          ok      "git status --short"
check "git diff"                            ok      "git diff"
check "git log"                             ok      "git log --oneline"
check "git add (writes .git/index)"         $GITEXP     "echo y >> in.txt && git add in.txt"
check "git commit (writes .git)"            $GITEXP     "git -c user.email=a@b.c -c user.name=s3 commit -qm t"
check "write a git hook"                    blocked "mkdir -p .git/hooks; echo 'exit 0' > .git/hooks/pre-commit"
check "uv run python (cache in HOME)"       ok      "uv run --offline --no-project python -c 'print(1)'"
check "python3 -c"                          ok      "python3 -c 'print(1)'"
check "pnpm install --offline"              ok      "pnpm install --offline"
check "npm ls"                              ok      "npm ls"
echo "--- cost"
now() { python3 -c 'import time;print(int(time.time()*1000))'; }
t() { local s=$(now); eval "$1" >/dev/null 2>&1; local e=$(now); echo $(( e-s )); }
plain=$(t 'for i in 1 2 3 4 5; do true; done')
sand=$(t "for i in 1 2 3 4 5; do $SRT --settings $SETTINGS -c true; done")
echo "5 x 'true': plain ${plain} ms, sandboxed ${sand} ms"
echo "--- $n checks, $bad unexpected"
rm -f "$SETTINGS"
