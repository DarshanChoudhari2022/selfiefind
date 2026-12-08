#!/usr/bin/env sh
# Downloads the free face models (OpenCV Zoo) and verifies their official SHA-256 hashes.
#   YuNet face detector   - MIT licence
#   SFace face recogniser - Apache 2.0 licence
set -eu
DIR="${1:-/models}"
mkdir -p "$DIR"

fetch() {
  name="$1"; sha="$2"; path="$3"
  out="$DIR/$name"
  if [ -f "$out" ] && echo "$sha  $out" | sha256sum -c - >/dev/null 2>&1; then
    echo "ok   $name"; return
  fi
  for url in \
    "https://github.com/opencv/opencv_zoo/raw/main/models/$path/$name" \
    "https://huggingface.co/opencv/$path/resolve/main/$name"; do
    echo "get  $url"
    if curl -fsSL --retry 3 -o "$out.tmp" "$url" && echo "$sha  $out.tmp" | sha256sum -c - >/dev/null 2>&1; then
      mv "$out.tmp" "$out"; echo "ok   $name"; return
    fi
  done
  echo "FAILED to download $name with the expected checksum" >&2
  rm -f "$out.tmp"; exit 1
}

fetch face_detection_yunet_2023mar.onnx \
  8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4 face_detection_yunet
fetch face_recognition_sface_2021dec.onnx \
  0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79 face_recognition_sface
