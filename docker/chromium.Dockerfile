FROM ubuntu:24.04 AS base
ENV LANG=C.UTF-8
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    ca-certificates curl file git lsb-release python3 sudo unzip xauth xvfb xz-utils \
    && rm -rf /var/lib/apt/lists/* \
    && install -d -o ubuntu -g ubuntu /home/ubuntu/porta-chromium
WORKDIR /opt/porta
ENTRYPOINT ["python3", "-Bu", "tests/partitions/build_local.py"]

FROM base AS preflight
COPY --chown=ubuntu:ubuntu tests/partitions/run.py tests/partitions/build_local.py tests/partitions/
USER ubuntu
CMD ["--preflight"]

FROM base AS builder
# Only the build-time dependency installer runs as root. Pin its decoded bytes.
COPY --chown=ubuntu:ubuntu tests/partitions/run.py tests/partitions/
RUN python3 -B - <<'PYTHON'
from pathlib import Path
import sys
sys.path.insert(0, "tests/partitions")
from run import VERSION, download

download(f"https://chromium.googlesource.com/chromium/src/+/refs/tags/{VERSION}/build/install-build-deps.py?format=TEXT",
         Path("/tmp/deps.py"), "7a24b2a9d6085f877fea87dd4d3d0bd9236b3ca3c2d07992af81ca7fdad25624", encoded=True)
PYTHON
RUN python3 /tmp/deps.py --no-prompt --no-arm --no-chromeos-fonts \
    && rm -rf /var/lib/apt/lists/* /tmp/deps.py
COPY --chown=ubuntu:ubuntu package*.json ./
COPY --chown=ubuntu:ubuntu app/ app/
COPY --chown=ubuntu:ubuntu browser/ browser/
COPY --chown=ubuntu:ubuntu tests/ tests/
USER ubuntu
