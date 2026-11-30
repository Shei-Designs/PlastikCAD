#!/usr/bin/env bash
# Expands a xacro file with the real xacro tool (ROS 2 Jazzy, in the Docker
# image tools/ros_smoke.sh builds), for comparison with the app's own
# expansion (src/io/xacro.ts). Every folder holding a package.xml under
# <packages> is made findable by $(find <name>).
#   tools/xacro_reference.sh <packages> <file.xacro, relative to packages> [out.urdf]
# The reference the tests compare against was written with:
#   tools/xacro_reference.sh fixtures/xacro feature_robot/urdf/feature_robot.urdf.xacro fixtures/xacro/feature_robot.urdf
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
packages=$(cd "$1" && pwd)
file=$2
out=${3:-/dev/stdout}
image=plastikcad-ros:jazzy
if ! docker image inspect "$image" >/dev/null 2>&1; then
  echo "Building $image..." >&2
  docker build -t "$image" "$here/ros" >&2
fi
docker run --rm -v "$packages:/packages:ro" "$image" bash -c '
  set -e
  source /opt/ros/jazzy/setup.bash
  prefix=/tmp/prefix
  mkdir -p $prefix/share/ament_index/resource_index/packages
  for xml in $(find /packages -name package.xml); do
    dir=$(dirname "$xml")
    name=$(sed -n "s:.*<name>\(.*\)</name>.*:\1:p" "$xml" | head -1)
    touch $prefix/share/ament_index/resource_index/packages/$name
    ln -s "$dir" $prefix/share/$name
  done
  export AMENT_PREFIX_PATH=$prefix:$AMENT_PREFIX_PATH
  xacro "/packages/'"$file"'"
' >"$out"
