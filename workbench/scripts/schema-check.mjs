import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { MIGRATIONS_DIR } from './migration-check.mjs'
import { generateSchemaSql, SCHEMA_PATH } from './schema-export.mjs'

const MAX_DIFF_LINES = 40
const CR_OR_CRLF_RE = /\r\n?/g
const CRLF_RE = /\r\n/g
const BLANK_LINE_SPLIT_RE = /\n{2,}/

function parseArgs(argv) {
  let migrationsDir = MIGRATIONS_DIR
  let schemaPath = SCHEMA_PATH
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--dir' && argv[i + 1]) {
      migrationsDir = resolve(argv[i + 1])
      i++
    } else if (argv[i] === '--schema' && argv[i + 1]) {
      schemaPath = resolve(argv[i + 1])
      i++
    }
  }
  return { migrationsDir, schemaPath }
}

function splitStatements(text) {
  return text
    .replace(CR_OR_CRLF_RE, '\n')
    .split(BLANK_LINE_SPLIT_RE)
    .map((block) => block.trim())
    .filter((block) => block.length > 0 && !block.startsWith('-- '))
}

function printDriftDetails(actualText, expectedText) {
  if (actualText.replace(CRLF_RE, '\n') === expectedText) {
    console.error('[schema-check] 检测到行尾差异: 实际文件包含 CRLF，要求统一 LF 换行。')
    return
  }

  const actualBlocks = new Set(splitStatements(actualText))
  const expectedBlocks = new Set(splitStatements(expectedText))
  const missingInActual = [...expectedBlocks].filter((block) => !actualBlocks.has(block))
  const extraInActual = [...actualBlocks].filter((block) => !expectedBlocks.has(block))

  if (missingInActual.length > 0 || extraInActual.length > 0) {
    console.error(
      `[schema-check] DDL 块差异: 缺失 ${missingInActual.length} 项, 多余/变更 ${extraInActual.length} 项。`,
    )
    let printed = 0
    for (const block of extraInActual) {
      if (printed >= MAX_DIFF_LINES) break
      const firstLine = block.split('\n')[0]
      console.error(`  - actual:   ${firstLine}`)
      printed++
    }
    for (const block of missingInActual) {
      if (printed >= MAX_DIFF_LINES) break
      const firstLine = block.split('\n')[0]
      console.error(`  + expected: ${firstLine}`)
      printed++
    }
  }

  const actualLines = actualText.split('\n')
  const expectedLines = expectedText.split('\n')
  let firstDiffIndex = 0
  while (
    firstDiffIndex < actualLines.length &&
    firstDiffIndex < expectedLines.length &&
    actualLines[firstDiffIndex] === expectedLines[firstDiffIndex]
  ) {
    firstDiffIndex++
  }

  const contextStart = Math.max(0, firstDiffIndex - 2)
  const remaining = Math.max(actualLines.length, expectedLines.length) - contextStart
  const previewLimit = Math.min(MAX_DIFF_LINES, remaining)
  console.error(`[schema-check] 首个文本差异位于第 ${firstDiffIndex + 1} 行:`)
  for (let offset = 0; offset < previewLimit; offset++) {
    const lineIdx = contextStart + offset
    const a = actualLines[lineIdx]
    const e = expectedLines[lineIdx]
    if (a === e) {
      console.error(`    ${lineIdx + 1}: ${a ?? ''}`)
    } else {
      if (a !== undefined) console.error(`  - ${lineIdx + 1}: ${JSON.stringify(a)}`)
      if (e !== undefined) console.error(`  + ${lineIdx + 1}: ${JSON.stringify(e)}`)
    }
  }
}

function main() {
  const { migrationsDir, schemaPath } = parseArgs(process.argv.slice(2))

  if (!existsSync(schemaPath)) {
    console.error(`[schema-check] ERROR: 缺少 schema 快照文件: ${schemaPath}`)
    console.error('[schema-check] 请运行 pnpm db:schema:export 生成 workbench/db/schema.sql。')
    process.exit(1)
  }

  let expected
  try {
    expected = generateSchemaSql(migrationsDir)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error(`[schema-check] ERROR: ${message}`)
    process.exit(1)
  }

  const actualBuffer = readFileSync(schemaPath)
  const expectedBuffer = Buffer.from(expected.content, 'utf8')

  if (actualBuffer.equals(expectedBuffer)) {
    console.log(
      `schema-check OK: ${schemaPath} matches ${expected.migrations.length} migrations (${expected.totalObjects} objects, ${expectedBuffer.length} bytes).`,
    )
    return
  }

  console.error(
    `[schema-check] ERROR: schema 漂移 (${schemaPath}: actual ${actualBuffer.length} bytes vs expected ${expectedBuffer.length} bytes)。`,
  )
  printDriftDetails(actualBuffer.toString('utf8'), expected.content)
  console.error('[schema-check] 请运行 pnpm db:schema:export 重新生成 workbench/db/schema.sql。')
  process.exit(1)
}

main()
