#!/bin/sh
set -eu
mkdir -p .workbench/tests
cd test
for file do
  case "$file" in
    test/*.test.ts) ;;
    *) exit 2 ;;
  esac
  shift
  set -- "$@" "${file#test/}"
done
exec node --permission --allow-fs-read=. --allow-fs-read=../src \
  --allow-fs-read=../node_modules --allow-fs-read=../package.json \
  --allow-fs-read=../.github/workflows/checks.yml --allow-fs-read=../.node-version \
  --allow-fs-read='../.workbench/tests/*' --allow-fs-write='../.workbench/tests/*' \
  --import ./guard.ts --test --test-isolation=none "$@"
