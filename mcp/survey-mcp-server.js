#!/usr/bin/env node
/**
 * Zero-dependency Stdio MCP Server for the PostHog Survey & Passive Demand Repository.
 *
 * Bridges local MCP hosts (Antigravity, Claude Code, Codex, Cursor) over stdio
 * to the remote Streamable HTTP endpoint (`POST ${POSTHOG_BASE_URL}/mcp`).
 *
 * Env vars:
 *   POSTHOG_BASE_URL - default: https://posthog-web-analytics-154630058653.us-central1.run.app
 *   POSTHOG_API_KEY  - value sent as `X-API-Key` header (INGEST_API_KEY or MCP_API_KEY)
 */

import readline from 'node:readline'

const BASE_URL = (process.env.POSTHOG_BASE_URL || 'https://posthog-web-analytics-154630058653.us-central1.run.app')
    .trim()
    .replace(/\/+$/, '')
const API_KEY = (process.env.POSTHOG_API_KEY || process.env.MCP_API_KEY || process.env.INGEST_API_KEY || '').trim()
const MCP_URL = `${BASE_URL}/mcp`

function writeMessage(msg) {
    process.stdout.write(`${JSON.stringify(msg)}\n`)
}

async function forwardRpc(rpcRequest) {
    const headers = {
        'Content-Type': 'application/json',
        Accept: 'application/json',
    }
    if (API_KEY) {
        headers['X-API-Key'] = API_KEY
    }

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
        process.stderr.write(`[survey-mcp-server] ${err instanceof Error ? err.message : String(err)}\n`)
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

process.stderr.write(`[survey-mcp-server] connected to ${MCP_URL}\n`)
