// Password reset integration: a one-time link sets a new password, revokes
// sessions, and cannot be used twice. Self-skips without a seeded DATABASE_URL.
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { passwordResets, users, createDb } from '@gfloge/db'
import { loadConfig } from '@gfloge/shared/config'
import type { FastifyInstance } from 'fastify'
import { buildServer } from '../src/app.js'
import { newSessionToken } from '../src/crypto.js'

const hasDb = !!process.env.DATABASE_URL

async function adminCookie(app: FastifyInstance): Promise<string> {
  const login = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    payload: { email: 'admin@gfloge.demo', password: 'demo-admin-1' },
  })
  assert.equal(login.statusCode, 200)
  return login.cookies.map((c) => `${c.name}=${c.value}`).join('; ')
}

test('password reset: one-time link sets a password and revokes sessions', { skip: !hasDb }, async (t) => {
  const app = await buildServer()
  t.after(async () => app.close())

  const email = `reset-${randomUUID()}@example.com`
  const created = await app.inject({
    method: 'POST',
    url: '/api/v1/admin/users',
    headers: { cookie: await adminCookie(app) },
    payload: { email, displayName: 'Reset Test', password: 'initial-password-1', role: 'user' },
  })
  assert.equal(created.statusCode, 200)
  const userId = (created.json() as { user: { id: string } }).user.id

  const userLogin = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    payload: { email, password: 'initial-password-1' },
  })
  assert.equal(userLogin.statusCode, 200)
  const userCookie = userLogin.cookies.map((c) => `${c.name}=${c.value}`).join('; ')

  const { db } = createDb(loadConfig().databaseUrl)
  const { token, tokenHash } = newSessionToken()
  await db.insert(passwordResets).values({
    userId,
    tokenHash,
    expiresAt: new Date(Date.now() + 30 * 60_000),
  })

  const reset = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/password-reset',
    payload: { token, password: 'brand-new-password-2' },
  })
  assert.equal(reset.statusCode, 200)
  assert.deepEqual(reset.json(), { ok: true })

  const staleSession = await app.inject({ method: 'GET', url: '/api/v1/me', headers: { cookie: userCookie } })
  assert.equal(staleSession.statusCode, 401, 'existing sessions must be revoked')

  const oldPassword = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    payload: { email, password: 'initial-password-1' },
  })
  assert.equal(oldPassword.statusCode, 401)

  const newPassword = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    payload: { email, password: 'brand-new-password-2' },
  })
  assert.equal(newPassword.statusCode, 200)

  const reuse = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/password-reset',
    payload: { token, password: 'another-password-3' },
  })
  assert.equal(reuse.statusCode, 400, 'a reset token is single-use')

  await db.delete(users).where(eq(users.id, userId))
})
