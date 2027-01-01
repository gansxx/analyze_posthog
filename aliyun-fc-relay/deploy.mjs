import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateRawSync } from 'node:zlib'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REGION = process.env.FC_REGION || 'cn-hongkong'
const FUNCTION_NAME = process.env.FC_FUNCTION_NAME || 'posthog-hk-relay'
const TRIGGER_NAME = process.env.FC_TRIGGER_NAME || 'http-relay'
const UPSTREAM_BASE_URL = (
    process.env.UPSTREAM_BASE_URL || 'https://posthog-web-analytics-154630058653.us-central1.run.app'
).replace(/\/+$/, '')
const UPSTREAM_TIMEOUT_MS = String(process.env.UPSTREAM_TIMEOUT_MS || '25000')
const ALLOWED_ORIGINS = process.env.ALLOWED_ORIGINS || '*'
const DRY_RUN = process.argv.includes('--dry-run')

function buildCrcTable() {
    const table = new Uint32Array(256)
    for (let i = 0; i < 256; i += 1) {
        let c = i
        for (let j = 0; j < 8; j += 1) {
            c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
        }
        table[i] = c >>> 0
    }
    return table
}

const CRC_TABLE = buildCrcTable()

function crc32(buf) {
    let crc = 0xffffffff
    for (let i = 0; i < buf.length; i += 1) {
        crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8)
    }
    return (crc ^ 0xffffffff) >>> 0
}

/**
 * Pure Node.js standard PKZIP builder (DEFLATE) with zero external dependencies.
 */
function buildZipBuffer(entries) {
    const localParts = []
    const centralParts = []
    let offset = 0

    for (const entry of entries) {
        const nameBuf = Buffer.from(entry.name, 'utf8')
        const dataBuf = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8')
        const compressed = deflateRawSync(dataBuf)
        const checksum = crc32(dataBuf)

        const localHeader = Buffer.alloc(30)
        localHeader.writeUInt32LE(0x04034b50, 0) // local file header signature
        localHeader.writeUInt16LE(20, 4) // version needed to extract
        localHeader.writeUInt16LE(0, 6) // general purpose bit flag
        localHeader.writeUInt16LE(8, 8) // compression method: DEFLATE
        localHeader.writeUInt16LE(0, 10) // mod time
        localHeader.writeUInt16LE(0, 12) // mod date
        localHeader.writeUInt32LE(checksum, 14)
        localHeader.writeUInt32LE(compressed.length, 18)
        localHeader.writeUInt32LE(dataBuf.length, 22)
        localHeader.writeUInt16LE(nameBuf.length, 26)
        localHeader.writeUInt16LE(0, 28) // extra field length

        localParts.push(localHeader, nameBuf, compressed)

        const centralHeader = Buffer.alloc(46)
        centralHeader.writeUInt32LE(0x02014b50, 0) // central file header signature
        centralHeader.writeUInt16LE(20, 4) // version made by
        centralHeader.writeUInt16LE(20, 6) // version needed to extract
        centralHeader.writeUInt16LE(0, 8) // flags
        centralHeader.writeUInt16LE(8, 10) // compression method: DEFLATE
        centralHeader.writeUInt16LE(0, 12) // mod time
        centralHeader.writeUInt16LE(0, 14) // mod date
        centralHeader.writeUInt32LE(checksum, 16)
        centralHeader.writeUInt32LE(compressed.length, 20)
        centralHeader.writeUInt32LE(dataBuf.length, 24)
        centralHeader.writeUInt16LE(nameBuf.length, 28)
        centralHeader.writeUInt16LE(0, 30) // extra length
        centralHeader.writeUInt16LE(0, 32) // comment length
        centralHeader.writeUInt16LE(0, 34) // disk number
        centralHeader.writeUInt16LE(0, 36) // internal attrs
        centralHeader.writeUInt32LE(0, 38) // external attrs
        centralHeader.writeUInt32LE(offset, 42) // local header offset

        centralParts.push(centralHeader, nameBuf)
        offset += localHeader.length + nameBuf.length + compressed.length
    }

    const centralDirSize = centralParts.reduce((sum, b) => sum + b.length, 0)
    const endOfCentral = Buffer.alloc(22)
    endOfCentral.writeUInt32LE(0x06054b50, 0)
    endOfCentral.writeUInt16LE(0, 4) // disk number
    endOfCentral.writeUInt16LE(0, 6) // central dir start disk
    endOfCentral.writeUInt16LE(entries.length, 8)
    endOfCentral.writeUInt16LE(entries.length, 10)
    endOfCentral.writeUInt32LE(centralDirSize, 12)
    endOfCentral.writeUInt32LE(offset, 16)
    endOfCentral.writeUInt16LE(0, 20) // comment length

    return Buffer.concat([...localParts, ...centralParts, endOfCentral])
}

function getAliyunEnv() {
    const env = { ...process.env }
    const exeDir = 'D:\\self_exe'
    if (existsSync(exeDir)) {
        const currentPath = env.PATH || ''
        if (!currentPath.toLowerCase().includes(exeDir.toLowerCase())) {
            env.PATH = `${exeDir};${currentPath}`
        }
    }
    return env
}

function runAliyun(args, { allowError = false } = {}) {
    const fullArgs = [...args, '--region', REGION, '--read-timeout', '30', '--connect-timeout', '15']
    try {
        const stdout = execFileSync('aliyun', fullArgs, {
            env: getAliyunEnv(),
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
        })
        return { ok: true, stdout: stdout.trim(), stderr: '' }
    } catch (err) {
        const stdout = String(err.stdout || '').trim()
        const stderr = String(err.stderr || '').trim()
        if (allowError) {
            return { ok: false, stdout, stderr, status: err.status }
        }
        console.error(`[ERROR] aliyun ${fullArgs.slice(0, 3).join(' ')} failed`)
        if (stdout) console.error('STDOUT:', stdout)
        if (stderr) console.error('STDERR:', stderr)
        process.exit(1)
    }
}

function runAliyunJson(args, options) {
    const res = runAliyun(args, options)
    if (!res.ok) return { ...res, data: null }
    try {
        return { ...res, data: res.stdout ? JSON.parse(res.stdout) : null }
    } catch {
        return { ...res, data: null }
    }
}

function main() {
    const zipBuffer = buildZipBuffer([
        { name: 'index.js', data: readFileSync(join(__dirname, 'index.js')) },
        { name: 'package.json', data: readFileSync(join(__dirname, 'package.json')) },
    ])
    const zipBase64 = zipBuffer.toString('base64')

    const functionBody = {
        runtime: 'nodejs20',
        handler: 'index.handler',
        cpu: 0.25,
        memorySize: 256,
        diskSize: 512,
        timeout: 30,
        instanceConcurrency: 20,
        internetAccess: true,
        description: 'Hong Kong FC 3.0 data-forwarding relay for posthog-web-analytics (GCP Cloud Run)',
        environmentVariables: {
            UPSTREAM_BASE_URL,
            UPSTREAM_TIMEOUT_MS,
            ALLOWED_ORIGINS,
        },
        code: { zipFile: zipBase64 },
    }

    const triggerBody = {
        triggerName: TRIGGER_NAME,
        triggerType: 'http',
        qualifier: 'LATEST',
        description: `Public HTTPS data relay trigger for ${FUNCTION_NAME}`,
        triggerConfig: JSON.stringify({
            authType: 'anonymous',
            methods: ['GET', 'POST', 'OPTIONS', 'HEAD'],
            disableURLInternet: false,
        }),
    }

    console.log(`[INFO] Region: ${REGION}`)
    console.log(`[INFO] Function: ${FUNCTION_NAME} (runtime=nodejs20, zipBytes=${zipBuffer.length})`)
    console.log(`[INFO] Upstream: ${UPSTREAM_BASE_URL}`)
    console.log(`[INFO] Trigger: ${TRIGGER_NAME} (http, anonymous)`)

    if (DRY_RUN) {
        const preview = { ...functionBody, code: { zipFile: `<${zipBase64.length} base64 chars>` } }
        console.log('[DRY-RUN] Function payload:', JSON.stringify(preview, null, 2))
        console.log('[DRY-RUN] Trigger payload:', JSON.stringify(triggerBody, null, 2))
        return
    }

    const existingFn = runAliyunJson(['fc', 'GetFunction', '--functionName', FUNCTION_NAME], {
        allowError: true,
    })

    let fnData
    if (!existingFn.ok) {
        console.log(`[ACTION] Creating FC 3.0 function '${FUNCTION_NAME}'...`)
        const created = runAliyunJson([
            'fc',
            'CreateFunction',
            '--body',
            JSON.stringify({ functionName: FUNCTION_NAME, ...functionBody }),
        ])
        fnData = created.data
        console.log(`[OK] Created function '${FUNCTION_NAME}'.`)
    } else {
        console.log(`[ACTION] Updating FC 3.0 function '${FUNCTION_NAME}'...`)
        const updated = runAliyunJson([
            'fc',
            'UpdateFunction',
            '--functionName',
            FUNCTION_NAME,
            '--body',
            JSON.stringify(functionBody),
        ])
        fnData = updated.data
        console.log(`[OK] Updated function '${FUNCTION_NAME}'.`)
    }

    const existingTrig = runAliyunJson(
        ['fc', 'GetTrigger', '--functionName', FUNCTION_NAME, '--triggerName', TRIGGER_NAME],
        { allowError: true }
    )

    let trigData
    if (!existingTrig.ok) {
        console.log(`[ACTION] Creating HTTP trigger '${TRIGGER_NAME}'...`)
        const createdTrig = runAliyunJson([
            'fc',
            'CreateTrigger',
            '--functionName',
            FUNCTION_NAME,
            '--body',
            JSON.stringify(triggerBody),
        ])
        trigData = createdTrig.data
        console.log(`[OK] Created HTTP trigger '${TRIGGER_NAME}'.`)
    } else {
        console.log(`[ACTION] Updating HTTP trigger '${TRIGGER_NAME}'...`)
        const { triggerName: _name, triggerType: _type, ...updateBody } = triggerBody
        const updatedTrig = runAliyunJson([
            'fc',
            'UpdateTrigger',
            '--functionName',
            FUNCTION_NAME,
            '--triggerName',
            TRIGGER_NAME,
            '--body',
            JSON.stringify(updateBody),
        ])
        trigData = updatedTrig.data
        console.log(`[OK] Updated HTTP trigger '${TRIGGER_NAME}'.`)
    }

    console.log('\n=== Deployment Summary ===')
    console.log('functionArn :', fnData?.functionArn || '(unknown)')
    console.log('urlInternet :', trigData?.httpTrigger?.urlInternet || '(unknown)')
    console.log('urlIntranet :', trigData?.httpTrigger?.urlIntranet || '(unknown)')
}

main()
