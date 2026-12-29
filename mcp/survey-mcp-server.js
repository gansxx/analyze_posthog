#!/usr/bin/env node
/**
 * Backwards-compatible Stdio MCP Server wrapper for the Surveys route (`/mcp/surveys`).
 * Delegates to `posthog-mcp-server.js` with `POSTHOG_MCP_ROUTE=surveys`.
 */

process.env.POSTHOG_MCP_ROUTE = process.env.POSTHOG_MCP_ROUTE || 'surveys'
await import('./posthog-mcp-server.js')
