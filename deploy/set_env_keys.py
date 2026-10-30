#!/usr/bin/env python3
"""Merge KEY=VALUE pairs (a JSON object on stdin) into an env file in place, keeping a timestamped backup and mode 600.
Values are never printed. Usage on the server:
    echo '{"GROQ_API_KEY": "..."}' | python3 deploy/set_env_keys.py /srv/plantotravel/env/staging.env
Then recreate the backend so it reads the new values (see docs/GO_LIVE_RUNBOOK.md)."""
import json
import os
import re
import shutil
import sys
import time

if len(sys.argv) != 2:
    sys.exit("usage: set_env_keys.py <env file>   (JSON object of KEY: value on stdin)")
path = sys.argv[1]
updates = json.load(sys.stdin)
if not isinstance(updates, dict) or not all(isinstance(k, str) and isinstance(v, str) for k, v in updates.items()):
    sys.exit("expected a JSON object whose keys and values are strings")
for key, value in updates.items():
    if not re.fullmatch(r"[A-Z][A-Z0-9_]*", key) or "\n" in value or "\r" in value:
        sys.exit(f"refusing {key!r}: bad name or a multi-line value")

backup = f"{path}.bak-{time.strftime('%Y%m%d-%H%M%S')}"
shutil.copy2(path, backup)
with open(path, encoding="utf-8") as f:
    lines = f.read().splitlines()


def render(key: str, value: str) -> str:
    # Compose expands $ in env files, so quote a value that contains one.
    return f"{key}='{value}'" if "$" in value else f"{key}={value}"


done: set[str] = set()
out: list[str] = []
for line in lines:
    key = line.split("=", 1)[0].strip() if "=" in line and not line.lstrip().startswith("#") else None
    if key in updates and key not in done:
        out.append(render(key, updates[key]))
        done.add(key)
        print(f"{key}: updated")
    else:
        out.append(line)
for key, value in updates.items():
    if key not in done:
        out.append(render(key, value))
        print(f"{key}: added")
with open(path, "w", encoding="utf-8") as f:
    f.write("\n".join(out) + "\n")
os.chmod(path, 0o600)
print(f"backup kept at {backup}")
