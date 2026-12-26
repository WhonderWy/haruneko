#!/usr/bin/env bash
# Run from the repository root. Keep Node selection local to this process.
set -e
nvm_script="${NVM_DIR:-$HOME/.nvm}/nvm.sh"
if [[ -s "$nvm_script" ]]; then
    source "$nvm_script" --no-use
    nvm use --silent
elif [[ "$(node -v)" != "$(<.nvmrc)" ]]; then
    echo "Expected Node $(<.nvmrc). Install that version or configure NVM_DIR." >&2
    exit 1
fi
if [[ $1 != launch ]]; then exec "$@"; fi

app=$2
mode=$3
port=3000
server=(node_modules/.bin/vite)
if [[ $mode == prod ]]; then
    port=5000
    server+=(preview)
fi
export ELECTRON_NO_DESKTOP_FILE=1
# Use the already-built artifacts. The npm launch and preview scripts rebuild.
cleanup() {
    trap - EXIT INT TERM
    if [[ -n ${desktop_pid:-} ]]; then kill -- "-$desktop_pid" 2>/dev/null || true; fi
    if [[ -n ${web_pid:-} ]]; then kill -- "-$web_pid" 2>/dev/null || true; fi
    wait || true
}
trap cleanup EXIT
trap 'exit 130' INT TERM
if curl -ks --max-time 1 "https://localhost:$port/" >/dev/null; then
    echo "Port $port is already in use. Stop the existing server first." >&2
    exit 1
fi
(cd web && exec setsid "../${server[@]}" --port="$port" --strictPort) &
web_pid=$!
for ((i=0; i<150; ++i)); do
    kill -0 "$web_pid"
    if curl -kfs --max-time 1 "https://localhost:$port/" >/dev/null; then break; fi
    sleep .2
done
if ((i == 150)); then echo 'Web server did not start.' >&2; exit 1; fi
setsid "node_modules/.bin/$app" "./app/$app/build" --origin="https://localhost:$port" --ignore-certificate-errors &
desktop_pid=$!
echo "Web PID $web_pid, $app PID $desktop_pid. Press Ctrl+C to stop both."
wait -n "$web_pid" "$desktop_pid"
