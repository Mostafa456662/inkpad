#!/bin/sh
# Independent groups run together; the speed test runs alone so its timing is fair.
cd "$(dirname "$0")/.." || exit 1
T=$(mktemp -d); bad=0
node test/shapes.js > "$T/0" 2>&1 & p0=$!
npx electron test/e2e.js ink > "$T/1" 2>&1 & p1=$!
npx electron test/e2e.js edit > "$T/2" 2>&1 & p2=$!
npx electron test/e2e.js files > "$T/3" 2>&1 & p3=$!
npx electron test/e2e.js library > "$T/4" 2>&1 & p4=$!
npx electron test/e2e.js pictures > "$T/7" 2>&1 & p7=$!
p5=; [ -n "$SHOTS" ] && { npx electron test/e2e.js shots > "$T/5" 2>&1 & p5=$!; }
for p in $p0 $p1 $p2 $p3 $p4 $p7 $p5; do wait "$p" || bad=1; done
npx electron test/e2e.js perf > "$T/6" 2>&1 || bad=1
cat "$T"/*; exit $bad
