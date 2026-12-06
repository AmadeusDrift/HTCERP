import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import JSZip from 'jszip'

const source = new URL('../extensions/tk-orders/', import.meta.url)
const files = [
  'manifest.json',
  'background.mjs',
  'orders.mjs',
  'pairing.mjs',
  'erp-pair.js',
  'collector.mjs',
  'collector.html',
  'collector-page.mjs',
  'source.js',
  'panel.html',
  'panel.css',
  'panel.mjs',
  'README.md',
  'Install-Login.cmd',
  'Setup-AutoRun.cmd',
  'windows/CredentialHost.cs',
  'windows/Install-CredentialHost.ps1',
  'windows/Schedule-Collector.ps1',
]
const zip = new JSZip()
for (const file of files) zip.file('tk-orders/' + file, await readFile(new URL(file, source)))
const bytes = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
const check = await JSZip.loadAsync(bytes, { checkCRC32: true })
for (const file of files) if (!check.file('tk-orders/' + file)) throw Error(`Missing ${file}`)
const { version, key } = JSON.parse(await check.file('tk-orders/manifest.json').async('string'))
if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error('Invalid extension version')
const extensionId = createHash('sha256')
  .update(Buffer.from(key, 'base64'))
  .digest('hex')
  .slice(0, 32)
  .replace(/./g, (digit) => String.fromCharCode(97 + Number.parseInt(digit, 16)))
const host = await check.file('tk-orders/windows/CredentialHost.cs').async('string')
if (!host.includes(`ExtensionId = "${extensionId}"`))
  throw Error('Windows installer has a different extension ID')
const folder =
  process.argv[2] ?? fileURLToPath(new URL('../apps/web/public/downloads/', import.meta.url))
await mkdir(folder, { recursive: true })
const output = join(folder, `TK-Order-Collector-v${version}.zip`)
await writeFile(output, bytes)
console.log(`TK 采集插件 ${version} · ${files.length} files · ${bytes.length} bytes · ${output}`)
