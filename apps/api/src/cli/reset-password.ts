// Server-side password reset tool.
//
// Usage (Docker):   docker compose exec app npm run reset-password -- you@example.com
// Usage (local):    npm run reset-password -- you@example.com
//
// Prints a single-use link valid for 30 minutes. The raw token is never stored:
// the database only keeps its SHA-256 hash, and using the link revokes every
// session for the account.
import { eq, lt } from 'drizzle-orm'
import { auditLog, closeDb, createDb, passwordResets, users } from '@gfloge/db'
import { databaseUrlFromEnv } from '@gfloge/shared/config'
import { newSessionToken } from '../crypto.js'

const RESET_TTL_MINUTES = 30

const USAGE = `Gfloge password reset

  npm run reset-password -- <email> [--base-url https://flights.example.com]

Creates a single-use link, valid for ${RESET_TTL_MINUTES} minutes. Set GF_PUBLIC_URL
or pass --base-url if the printed localhost URL is not how you reach Gfloge.`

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

function defaultBaseUrl(): string {
  if (process.env.GF_PUBLIC_URL?.trim()) return process.env.GF_PUBLIC_URL.trim()
  return `http://localhost:${process.env.GF_HTTP_PORT ?? 8080}`
}

const args = parseArgs(process.argv.slice(2))
if (args.help || !args.email) {
  console.log(USAGE)
  process.exit(args.help ? 0 : 1)
}

const email = args.email.trim().toLowerCase()
const baseUrl = (args.baseUrl?.trim() || defaultBaseUrl()).replace(/\/+$/, '')
const { db } = createDb(databaseUrlFromEnv())

try {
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
    console.log('If that host is wrong, rerun with --base-url or set GF_PUBLIC_URL.')
  }
} finally {
  await closeDb()
}
