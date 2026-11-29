FROM python:3.12.12-slim-bookworm@sha256:593bd06efe90efa80dc4eee3948be7c0fde4134606dd40d8dd8dbcade98e669c
RUN python -m pip install --no-cache-dir --no-deps \
    coverage==7.10.7 pytest==8.4.2 iniconfig==2.1.0 packaging==25.0 \
    pluggy==1.6.0 pygments==2.19.2
