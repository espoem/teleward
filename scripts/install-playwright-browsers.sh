#!/bin/sh
# Installs the named Playwright browsers and their system packages. The runner's apt mirror sometimes serves an index
# without the universe packages Playwright needs ("E: Unable to locate package libavif16"), so a failed install
# refreshes the apt index and tries again, three times at most.
set -eu
attempt=1
until pnpm -C apps/web-e2e exec playwright install --with-deps "$@"; do
	if [ "$attempt" -ge 3 ]; then
		exit 1
	fi
	echo "::warning::playwright install failed on attempt ${attempt}; refreshing the apt index and retrying"
	sleep $((attempt * 20))
	sudo apt-get update
	attempt=$((attempt + 1))
done
