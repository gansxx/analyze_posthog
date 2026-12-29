#!/usr/bin/env node
/**
 * Zero-dependency Stdio MCP Bridge for the Analyze PostHog Multi-Route MCP Platform.
 *
 * Bridges local MCP hosts (Antigravity, Claude Code, Codex, Cursor) over stdio
 * to the remote Streamable HTTP endpoints:
 *   - hub (default): /mcp
 *   - projects:      /mcp/projects
 *   - surveys:       /mcp/surveys
 *   - analytics:     /mcp/analytics
 *
 * CLI flags:
 *   --route=<hub|projects|surveys|analytics>
 *   --features=<csv>
 *   --tools=<csv>
 *   --readonly
 *   --project-id=<id>
 *
 * Env vars:
 *   POSTHOG_BASE_URL     - default: https://posthog-web-analytics-154630058653.us-central1.run.app
 *   POSTHOG_API_KEY      - value sent as `X-API-Key` (fallback: MCP_API_KEY, INGEST_API_KEY)
 *   POSTHOG_MCP_ROUTE    - hub | projects | surveys | analytics
 *   POSTHOG_MCP_FEATURES - optional comma-separated feature filter
 *   POSTHOG_MCP_TOOLS    - optional comma-separated tool allowlist
 *   POSTHOG_MCP_READONLY - "true" | "1" to enforce read-only mode
 *   POSTHOG_PROJECT_ID   - optional pinned project ID (`X-Project-Id`)
 */

import readline from 'node:readline'

const ROUTE_PATHS = {
    hub: '/mcp',
    projects: '/mcp/projects',
    project: '/mcp/projects',
    workspace: '/mcp/projects',
    surveys: '/mcp/surveys',
    survey: '/mcp/surveys',
    analytics: '/mcp/analytics',
}

function parseCliArgs(argv) {
    const out = {}
    for (const arg of argv) {
        if (arg === '--readonly') {
            out.readonly = true
        } else if (arg.startsWith('--route=')) {
            out.route = arg.slice('--route='.length).trim()
        } else if (arg.startsWith('--features=')) {
            out.features = arg.slice('--features='.length).trim()
        } else if (arg.startsWith('--tools=')) {
            out.tools = arg.slice('--tools='.length).trim()
        } else if (arg.startsWith('--project-id=')) {
            out.projectId = arg.slice('--project-id='.length).trim()
        }
    }
    return out
}

const cli = parseCliArgs(process.argv.slice(2))
const BASE_URL = (process.env.POSTHOG_BASE_URL || 'https://posthog-web-analytics-154630058653.us-central1.run.app')
    .trim()
    .replace(/\/+$/, '')
const API_KEY = (process.env.POSTHOG_API_KEY || process.env.MCP_API_KEY || process.env.INGEST_API_KEY || '').trim()
const ROUTE_KEY = (cli.route || process.env.POSTHOG_MCP_ROUTE || 'hub').trim().toLowerCase()
const ROUTE_PATH = ROUTE_PATHS[ROUTE_KEY] || '/mcp'
const FEATURES = (cli.features || process.env.POSTHOG_MCP_FEATURES || '').trim()
const TOOLS = (cli.tools || process.env.POSTHOG_MCP_TOOLS || '').trim()
const PROJECT_ID = (cli.projectId || process.env.POSTHOG_PROJECT_ID || '').trim()
const READ_ONLY =
    Boolean(cli.readonly) ||
    ['true', '1', 'yes'].includes(String(process.env.POSTHOG_MCP_READONLY || '').trim().toLowerCase())

const targetUrl = new URL(`${BASE_URL}${ROUTE_PATH}`)
if (FEATURES) targetUrl.searchParams.set('features', FEATURES)
if (TOOLS) targetUrl.searchParams.set('tools', TOOLS)
if (READ_ONLY) targetUrl.searchParams.set('readonly', 'true')
const MCP_URL = targetUrl.toString()

function writeMessage(msg) {
    process.stdout.write(`${JSON.stringify(msg)}\n`)
}

async function forwardRpc(rpcRequest) {
    const headers = {
        'Content-Type': 'application/json',
        Accept: 'application/json',
    }
    if (API_KEY) headers['X-API-Key'] = API_KEY
    if (PROJECT_ID) headers['X-Project-Id'] = PROJECT_ID
    if (READ_ONLY) headers['X-PostHog-Read-Only'] = 'true'

    const res = await fetch(MCP_URL, {
        method: 'POST',
        headers,
        body: JSON.stringify(rpcRequest),
    })

    if (res.status === 202) {
        return null
    }

    const text = await res.text()
    if (!res.ok) {
        throw new Error(`MCP HTTP ${res.status}: ${text || res.statusText}`)
    }
    if (!text.trim()) {
        return null
    }
    return JSON.parse(text)
}

const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
})

rl.on('line', async (line) => {
    const trimmed = line.trim()
    if (!trimmed) return

    let req
    try {
        req = JSON.parse(trimmed)
    } catch (err) {
        writeMessage({
            jsonrpc: '2.0',
            id: null,
            error: {
                code: -32700,
                message: `Parse error: ${err instanceof Error ? err.message : String(err)}`,
            },
        })
        return
    }

    const isNotification = req.id === undefined || req.id === null
    try {
        const resp = await forwardRpc(req)
        if (resp && !isNotification) {
            writeMessage(resp)
        }
    } catch (err) {
        process.stderr.write(`[posthog-mcp-server] ${err instanceof Error ? err.message : String(err)}\n`)
        if (!isNotification) {
            writeMessage({
                jsonrpc: '2.0',
                id: req.id,
                error: {
                    code: -32603,
                    message: err instanceof Error ? err.message : String(err),
                },
            })
        }
    }
})

process.stderr.write(`[posthog-mcp-server] connected to ${MCP_URL}\n`)
