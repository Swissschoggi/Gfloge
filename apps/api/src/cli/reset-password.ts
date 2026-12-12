// Server-side password reset tool.
//
// Usage (Docker):   docker compose exec app npm run reset-password -- you@example.com
// Usage (local):    npm run reset-password -- you@example.com
//
// Prints a single-use link valid for 30 minutes. The raw token is never stored:
// the database only keeps its SHA-256 hash, and using the link revokes every
// session for the account.
import { eq, lt } from 'drizzle-orm'
import { auditLog, closeDb, createDb, instanceSettings, passwordResets, users } from '@gfloge/db'
import { databaseUrlFromEnv } from '@gfloge/shared/config'
import { newSessionToken } from '../crypto.js'

const RESET_TTL_MINUTES = 30

const USAGE = `Gfloge password reset

  npm run reset-password -- <email> [--base-url https://flights.example.com]

Creates a single-use link, valid for ${RESET_TTL_MINUTES} minutes. The base address comes
from --base-url, GF_PUBLIC_URL, or Settings -> Instance -> Public URL (in that order).`

function parseArgs(argv: string[]): { email?: string; baseUrl?: string; help?: boolean } {
  const result: { email?: string; baseUrl?: string; help?: boolean } = {}
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--help' || arg === '-h') result.help = true
    else if (arg === '--base-url') result.baseUrl = argv[++index]
    else if (arg?.startsWith('--base-url=')) result.baseUrl = arg.slice('--base-url='.length)
    else if (!result.email) result.email = arg
  }
  return result
}

/** Accept only a full http(s) base URL; drop any query, hash and trailing slash. */
function cleanBaseUrl(value: string): string | null {
  try {
    const parsed = new URL(value.trim())
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    parsed.search = ''
    parsed.hash = ''
    return parsed.toString().replace(/\/+$/, '')
  } catch {
    return null
  }
}

async function storedPublicUrl(db: ReturnType<typeof createDb>['db']): Promise<string | null> {
  const rows = await db
    .select({ value: instanceSettings.value })
    .from(instanceSettings)
    .where(eq(instanceSettings.key, 'public_url'))
    .limit(1)
  const stored = (rows[0]?.value as { url?: unknown } | undefined)?.url
  return typeof stored === 'string' ? cleanBaseUrl(stored) : null
}

const args = parseArgs(process.argv.slice(2))
if (args.help || !args.email) {
  console.log(USAGE)
  process.exit(args.help ? 0 : 1)
}

const email = args.email.trim().toLowerCase()
const explicitBaseUrl = args.baseUrl?.trim() || process.env.GF_PUBLIC_URL?.trim()
const { db } = createDb(databaseUrlFromEnv())

try {
  const stored = explicitBaseUrl ? null : await storedPublicUrl(db)
  const baseUrl = explicitBaseUrl
    ? cleanBaseUrl(explicitBaseUrl)
    : (stored ?? `http://localhost:${process.env.GF_HTTP_PORT ?? 8080}`)

  if (!baseUrl) {
    console.error('That base URL is not a full http:// or https:// address.')
    process.exitCode = 1
  } else {
    const rows = await db
      .select({
        id: users.id,
        email: users.email,
        displayName: users.displayName,
        deactivatedAt: users.deactivatedAt,
      })
      .from(users)
      .where(eq(users.email, email))
      .limit(1)
    const user = rows[0]

    if (!user) {
      console.error(`No account exists for ${email}.`)
      process.exitCode = 1
    } else if (user.deactivatedAt) {
      console.error(`${email} is deactivated. Reactivate the account before resetting its password.`)
      process.exitCode = 1
    } else {
      const { token, tokenHash } = newSessionToken()
      const expiresAt = new Date(Date.now() + RESET_TTL_MINUTES * 60_000)
      await db.transaction(async (tx) => {
        // One outstanding reset link per account; also sweep expired rows.
        await tx.delete(passwordResets).where(eq(passwordResets.userId, user.id))
        await tx.delete(passwordResets).where(lt(passwordResets.expiresAt, new Date()))
        await tx.insert(passwordResets).values({ userId: user.id, tokenHash, expiresAt })
        await tx.insert(auditLog).values({
          action: 'password_reset_requested',
          subject: user.email,
        })
      })

      console.log('')
      console.log(`Password reset link for ${user.displayName} <${user.email}>`)
      console.log(`Valid for ${RESET_TTL_MINUTES} minutes, single use:`)
      console.log('')
      console.log(`  ${baseUrl}/reset-password?token=${token}`)
      console.log('')
      if (!explicitBaseUrl && !stored) {
        console.log('No public URL is configured, so this uses localhost.')
        console.log('Set it once in Settings -> Instance -> Public URL, or export GF_PUBLIC_URL.')
      } else {
        console.log('If that host is wrong, rerun with --base-url or update Settings -> Instance.')
      }
    }
  }
} finally {
  await closeDb()
}
