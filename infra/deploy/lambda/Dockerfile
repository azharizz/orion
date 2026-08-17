FROM public.ecr.aws/lambda/python:3.11

# Build context: the Orion repository root. The resulting zip is copied out
# by package-lambda.sh and uploaded to the versioned deployment bucket.
COPY backend /opt/orion-backend
COPY infra/deploy/lambda/handler.py /opt/orion-handler/handler.py

RUN mkdir -p /asset \
    && python -m pip install --no-cache-dir --upgrade pip \
    && python -m pip install --no-cache-dir --target /asset \
       "/opt/orion-backend[live]" \
       "mangum>=0.17,<1" \
    && cp /opt/orion-handler/handler.py /asset/handler.py

RUN python - <<'PY'
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

root = Path('/asset')
archive = Path('/tmp/orion-api.zip')
with ZipFile(archive, 'w', compression=ZIP_DEFLATED) as target:
    for path in sorted(root.rglob('*')):
        if path.is_file():
            target.write(path, path.relative_to(root))
PY
RUN cp /tmp/orion-api.zip /asset/orion-api.zip

CMD ["handler.handler"]
