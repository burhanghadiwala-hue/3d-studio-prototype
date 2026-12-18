#!/bin/bash
# Builds xatlas (MIT) to WebAssembly with 32-bit mesh indices.
# Output: public/xatlas32/xatlas.mjs + xatlas.wasm
# Needs the Emscripten SDK on PATH (source emsdk_env.sh).
set -e
cd "$(dirname "$0")"
OUT=../public/xatlas32
mkdir -p "$OUT"
emcc \
  -std=c++14 -O3 -DNDEBUG -DXA_MULTITHREADED=0 \
  --bind --no-entry \
  -s ALLOW_MEMORY_GROWTH=1 -s MAXIMUM_MEMORY=4GB \
  -s MODULARIZE=1 -s EXPORT_ES6=1 -s ENVIRONMENT=web,worker,node \
  -s EXPORT_NAME=createXAtlasModule \
  -s EXPORTED_RUNTIME_METHODS=HEAPU32,HEAPF32 \
  --js-library web/jslib.js \
  web/xatlas_web.cpp xatlas/xatlas.cpp \
  -o "$OUT/xatlas.mjs"
echo "Built $OUT/xatlas.mjs and xatlas.wasm"
