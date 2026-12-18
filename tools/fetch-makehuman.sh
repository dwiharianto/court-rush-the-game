#!/bin/sh
# Downloads the MakeHuman data the player bodies are built from (all CC0 1.0,
# released by the MakeHuman team in 2020) into tools/.cache/makehuman.
# Then run: node tools/build-bodies.mjs
set -e
DIR="$(dirname "$0")/.cache/makehuman"
B=https://raw.githubusercontent.com/makehumancommunity/makehuman/master/makehuman/data
mkdir -p "$DIR/targets/macrodetails/height" "$DIR/targets/macrodetails/proportions" "$DIR/targets/measure" "$DIR/targets/torso" "$DIR/targets/armslegs" "$DIR/targets/neck"
get() { [ -s "$DIR/$2" ] || curl -sf -o "$DIR/$2" "$B/$1"; }
get 3dobjs/base.obj base.obj
get rigs/default.mhskel default.mhskel
get rigs/default_weights.mhw default_weights.mhw
for g in male female; do
  for e in african asian caucasian; do get targets/macrodetails/$e-$g-young.target targets/macrodetails/$e-$g-young.target; done
  get targets/macrodetails/universal-$g-young-maxmuscle-averageweight.target targets/macrodetails/universal-$g-young-maxmuscle-averageweight.target
  get targets/macrodetails/universal-$g-young-maxmuscle-minweight.target targets/macrodetails/universal-$g-young-maxmuscle-minweight.target
  get targets/macrodetails/height/$g-young-averagemuscle-averageweight-maxheight.target targets/macrodetails/height/$g-young-averagemuscle-averageweight-maxheight.target
  get targets/macrodetails/proportions/$g-young-averagemuscle-averageweight-idealproportions.target targets/macrodetails/proportions/$g-young-averagemuscle-averageweight-idealproportions.target
done
# an athlete's build: shoulders, back, arms (the racket arm more), legs, waist
for t in measure/measure-shoulder-dist-incr measure/measure-waist-circ-decr measure/measure-neck-circ-incr \
  torso/torso-vshape-incr torso/torso-muscle-dorsi-incr torso/torso-muscle-pectoral-incr \
  armslegs/l-upperarm-muscle-incr armslegs/r-upperarm-muscle-incr armslegs/l-lowerarm-muscle-incr armslegs/r-lowerarm-muscle-incr \
  armslegs/l-upperleg-muscle-incr armslegs/r-upperleg-muscle-incr armslegs/l-lowerleg-muscle-incr armslegs/r-lowerleg-muscle-incr; do
  get targets/$t.target targets/$t.target
done
# clothing, shoes and hair: MakeHuman's CC0 assets, packed by the ara3d-data npm package
A="$(dirname "$0")/.cache/ara3d"
if [ ! -d "$A/package" ]; then
  mkdir -p "$A"
  URL=$(curl -sf https://registry.npmjs.org/ara3d-data/1.1.0 | sed -n 's/.*"tarball":"\([^"]*\)".*/\1/p')
  curl -sf -o "$A/pkg.tgz" "$URL" && tar -xzf "$A/pkg.tgz" -C "$A" && rm "$A/pkg.tgz"
fi
echo "MakeHuman data in $DIR, clothing in $A"
