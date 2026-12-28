import { copyFile, mkdir } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const outDir = resolve(__dirname, '../demo/public/docs')
await mkdir(outDir, { recursive: true })

for (const file of ['index.html', 'styles.css', 'app.js']) {
    await copyFile(join(__dirname, file), join(outDir, file))
}
console.log('[docs-site] Built demo/public/docs/')
