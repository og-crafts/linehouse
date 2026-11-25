#!/bin/bash
# Builds and runs the named walks, or all of them. One line per walk; a failure shows its end.
cd "$(dirname "$0")/../.."; export PATH=$HOME/.local/node/bin:$HOME/.cargo/bin:$PATH CARGO_BUILD_JOBS=2
npx tsc --noEmit && npx vite build >/dev/null 2>&1 && nice cargo build -q -p linehouse --features tauri/custom-protocol 2>/dev/null || { echo "build failed"; exit 1; }
for w in ${@:-walk walk2 walk4 walk5}; do lab/up.sh "${TMUXV:-3.6}" >/dev/null 2>&1; if T=400 lab/ui/run.sh $w.py >/tmp/lh-$w.log 2>&1; then echo "PASS $w"; else echo "FAIL $w"; grep -v "^  File\|\^\^" /tmp/lh-$w.log | grep -A3 -E 'ok$|Error|line [0-9]+, in <mod' | cut -c1-600 | tail -30; fi; done
