FROM python:3.12-slim-bookworm
WORKDIR /app
COPY --chmod=0555 cd-api cd-events /app/
COPY problems /app/problems
USER 10001:10001
ENV API_HOST=0.0.0.0 API_PORT=8788 PROBLEMS_DIR=/app/problems
ENTRYPOINT ["/app/cd-api"]
