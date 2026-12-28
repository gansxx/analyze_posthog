import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const srcFile = join(__dirname, 'src', 'index.js')
const dtsFile = join(__dirname, 'src', 'index.d.ts')
const distDir = join(__dirname, 'dist')
const publicSdkDir = resolve(__dirname, '../demo/public/sdk')

await mkdir(distDir, { recursive: true })
await mkdir(publicSdkDir, { recursive: true })

const code = await readFile(srcFile, 'utf8')
await writeFile(join(distDir, 'index.js'), code, 'utf8')
await copyFile(dtsFile, join(distDir, 'index.d.ts'))
await writeFile(join(publicSdkDir, 'posthog-stateless-sdk.js'), code, 'utf8')

console.log('[sdk] Built sdk/dist/index.js, index.d.ts and demo/public/sdk/posthog-stateless-sdk.js')
