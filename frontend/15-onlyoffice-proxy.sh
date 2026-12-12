#!/bin/sh
set -eu
export LC_ALL=C
# An origin only: never interpolate userinfo, paths, whitespace or nginx directives.
invalid() {
    echo 'ONLYOFFICE_PROXY_TARGET must be an HTTP(S) origin without credentials or a path.' >&2
    exit 1
}
target=${ONLYOFFICE_PROXY_TARGET:-}
# grep matches individual lines; reject control characters/newlines before it.
case "$target" in ''|*[!A-Za-z0-9.:/\[\]-]*) invalid ;; esac
printf '%s\n' "$target" | grep -Eq '^https?://([A-Za-z0-9][A-Za-z0-9.-]*|\[[0-9A-Fa-f:]+\])(:[0-9]{1,5})?$' || invalid
port=${target##*:}
case "$port" in
    *[!0-9]*) ;;
    *) [ "$port" -ge 1 ] && [ "$port" -le 65535 ] || invalid ;;
esac
