# syntax=docker/dockerfile:1
# Build from the repository root with -f services/coach/Dockerfile .
FROM ghcr.io/astral-sh/uv:0.11.28 AS uv
FROM python:3.12-slim-bookworm AS dependencies
COPY --from=uv /uv /usr/local/bin/uv
WORKDIR /srv/services/coach
ENV UV_PYTHON_DOWNLOADS=never UV_LINK_MODE=copy
COPY services/coach/pyproject.toml services/coach/uv.lock ./
RUN --mount=type=cache,target=/root/.cache/uv uv sync --frozen --no-dev --no-install-project

FROM python:3.12-slim-bookworm
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 STEP_REPO_ROOT=/srv \
    PATH="/srv/services/coach/.venv/bin:$PATH"
WORKDIR /srv/services/coach
COPY --from=dependencies /srv/services/coach/.venv ./.venv
COPY services/coach/step_ai ./step_ai
COPY contracts/coach/*.json /srv/contracts/coach/
COPY tools/illustrations/data/ /srv/tools/illustrations/data/
COPY tools/practice/data/ /srv/tools/practice/data/
COPY site/public/i18n/en/ /srv/site/public/i18n/en/
USER 10001:10001
EXPOSE 8810 8811
ENTRYPOINT ["python", "-m", "step_ai"]
CMD ["serve"]
