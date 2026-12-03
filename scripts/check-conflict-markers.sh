#!/bin/sh
# Fails when a file has a merge conflict marker at the start of a line, the diff3 base marker (seven pipes) included.
# hk's builtin check_merge_conflict does not know that one, and it once reached the glossary and the runbook.
set -eu
status=0
grep -InEH '^(<{7}|>{7}|\|{7})( |$)|^={7}$' -- "$@" || status=$?
case "$status" in
0)
	echo 'Merge conflict markers found.' >&2
	exit 1
	;;
1) exit 0 ;;
*) exit "$status" ;;
esac
