import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'

export const MIGRATIONS_DIR = fileURLToPath(new URL('../migrations', import.meta.url))

const MIGRATION_FILENAME_RE = /^(\d{4})_[a-z0-9_]+\.sql$/
const SQL_FILE_RE = /\.sql$/i

const ALLOWED_DUPLICATE_PREFIXES = new Map([
  ['0102', ['0102_product_sales_identities.sql', '0102_remote_amazon_exports.sql']],
])

function compareAscii(a, b) {
  if (a < b) return -1
  if (a > b) return 1
  return 0
}

function isDirectExecution(metaUrl) {
  const entry = process.argv[1]
  if (!entry) return false
  const actual = resolve(entry)
  const expected = resolve(fileURLToPath(metaUrl))
  return process.platform === 'win32'
    ? actual.toLowerCase() === expected.toLowerCase()
    : actual === expected
}

function parseDirArg(argv) {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--dir' && argv[i + 1]) return resolve(argv[i + 1])
  }
  return MIGRATIONS_DIR
}

export function loadAndValidateMigrations(migrationsDir = MIGRATIONS_DIR) {
  const errors = []
  const warnings = []

  if (!existsSync(migrationsDir)) {
    return {
      migrations: [],
      errors: [`迁移目录不存在: ${migrationsDir}`],
      warnings,
    }
  }

  const entries = readdirSync(migrationsDir, { withFileTypes: true })
  const sqlNames = entries
    .filter((entry) => entry.isFile() && SQL_FILE_RE.test(entry.name))
    .map((entry) => entry.name)
    .sort(compareAscii)

  if (sqlNames.length === 0) {
    errors.push(`迁移目录中未找到任何 .sql 文件: ${migrationsDir}`)
    return { migrations: [], errors, warnings }
  }

  const valid = []
  const byPrefix = new Map()

  for (const name of sqlNames) {
    const match = MIGRATION_FILENAME_RE.exec(name)
    if (!match) {
      errors.push(`非法迁移文件名（需匹配 ^\\d{4}_[a-z0-9_]+\\.sql$）: ${name}`)
      continue
    }

    const prefix = match[1]
    const number = Number.parseInt(prefix, 10)
    if (number < 1) {
      errors.push(`迁移编号必须大于等于 0001: ${name}`)
      continue
    }

    const fullPath = join(migrationsDir, name)
    const sql = readFileSync(fullPath, 'utf8')
    if (sql.trim().length === 0) {
      errors.push(`迁移文件为空: ${name}`)
      continue
    }

    const list = byPrefix.get(prefix) ?? []
    list.push(name)
    byPrefix.set(prefix, list)
    valid.push({ name, prefix, number, path: fullPath, sql })
  }

  for (const [prefix, names] of byPrefix.entries()) {
    if (names.length <= 1) continue
    const allowed = ALLOWED_DUPLICATE_PREFIXES.get(prefix)
    const matchesWhitelist =
      allowed !== undefined &&
      allowed.length === names.length &&
      allowed.every((expectedName, index) => expectedName === names[index])
    if (!matchesWhitelist) {
      errors.push(`发现未授权的重复迁移编号 ${prefix}: ${names.join(', ')}`)
    }
  }

  let prevNumber = 0
  let prevPrefix = null
  for (const migration of valid) {
    if (migration.prefix === prevPrefix) continue
    if (migration.number <= prevNumber) {
      errors.push(
        `迁移编号未单调递增: ${migration.name} (前一个编号 ${String(prevNumber).padStart(4, '0')})`,
      )
    } else if (prevNumber > 0 && migration.number > prevNumber + 1) {
      warnings.push(
        `检测到迁移编号跳号: ${String(prevNumber).padStart(4, '0')} -> ${migration.prefix} (${migration.name})`,
      )
    }
    prevNumber = migration.number
    prevPrefix = migration.prefix
  }

  return { migrations: valid, errors, warnings }
}

export function applyMigrationsToMemoryDb(migrations) {
  const db = new DatabaseSync(':memory:')
  try {
    db.exec('PRAGMA foreign_keys = ON;')
    for (const migration of migrations) {
      try {
        db.exec(migration.sql)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        throw new Error(`执行迁移失败 [${migration.name}]: ${message}`, { cause: error })
      }
    }

    const fkViolations = db.prepare('PRAGMA foreign_key_check').all()
    if (fkViolations.length > 0) {
      throw new Error(
        `外键一致性检查失败 (${fkViolations.length} 条): ${JSON.stringify(fkViolations[0])}`,
      )
    }

    const integrityRows = db.prepare('PRAGMA integrity_check').all()
    const failedIntegrity = integrityRows.filter((row) => row.integrity_check !== 'ok')
    if (failedIntegrity.length > 0) {
      throw new Error(`数据库完整性检查失败: ${JSON.stringify(failedIntegrity)}`)
    }

    return db
  } catch (error) {
    db.close()
    throw error
  }
}

function main() {
  const migrationsDir = parseDirArg(process.argv.slice(2))
  const { migrations, errors, warnings } = loadAndValidateMigrations(migrationsDir)

  for (const warning of warnings) {
    console.warn(`[migration-check] WARN: ${warning}`)
  }

  if (errors.length > 0) {
    for (const error of errors) {
      console.error(`[migration-check] ERROR: ${error}`)
    }
    process.exit(1)
  }

  let db
  try {
    db = applyMigrationsToMemoryDb(migrations)
    const objectCountRow = db
      .prepare(
        `SELECT COUNT(*) AS count
         FROM sqlite_master
         WHERE sql IS NOT NULL
           AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'
           AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\'
           AND name <> 'd1_migrations'
           AND name NOT LIKE 'd1\\_migrations\\_%' ESCAPE '\\'`,
      )
      .get()
    const first = migrations[0]?.prefix ?? '0000'
    const last = migrations.at(-1)?.prefix ?? '0000'
    console.log(
      `migration-check OK: ${migrations.length} migrations (${first}..${last}), ${objectCountRow.count} schema objects, 0 SQL errors.`,
    )
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error(`[migration-check] ERROR: ${message}`)
    process.exit(1)
  } finally {
    db?.close()
  }
}

if (isDirectExecution(import.meta.url)) {
  main()
}
