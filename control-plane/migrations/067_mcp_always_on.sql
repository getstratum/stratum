-- 067_mcp_always_on.sql
--
-- An MCP server applications offer without the person choosing it (the
-- chat portal of Stratum Enterprise: Google Workspace's servers, say). The
-- model opens it when the person asks for something of it. Gateways from
-- 1.3 say it in GET /v1/stratum/mcp; each team's policy still decides
-- whether it may use the server at all.

ALTER TABLE mcp_servers ADD COLUMN IF NOT EXISTS always_on BOOLEAN NOT NULL DEFAULT false;
