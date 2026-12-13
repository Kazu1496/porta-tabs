#!/usr/bin/env python3
"""Respond only to a lab tab marker, without reading or storing user data."""
import json
import struct
import sys

size, = struct.unpack("=I", sys.stdin.buffer.read(4))
if not 0 < size <= 64:
    sys.exit(1)
request = json.loads(sys.stdin.buffer.read(size))
if request not in ({"tab": "a"}, {"tab": "b"}):
    sys.exit(1)
response = json.dumps({"received": request["tab"]}).encode("utf-8")
sys.stdout.buffer.write(struct.pack("=I", len(response)) + response)
