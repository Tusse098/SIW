# The sandbox for the AI window. Build with `npm run build:claude`; rebuild to update Claude Code.
FROM node:22-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/* \
  && npm install -g @anthropic-ai/claude-code
COPY notebook.js mcp.json /opt/
ENV DISABLE_AUTOUPDATER=1
ENTRYPOINT ["claude"]
