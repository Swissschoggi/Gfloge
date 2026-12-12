import type { FastifyInstance, FastifyRequest } from 'fastify'
import { eq, inArray } from 'drizzle-orm'
import { auditLog, instanceSettings, passwordResets, providerState, sessions, users } from '@gfloge/db'
import { changePasswordSchema, preferencesSchema } from '@gfloge/shared'
import { hashPassword, verifyPassword } from '../crypto.js'
import { SESSION_COOKIE } from '../auth.js'

const userId = (req: FastifyRequest): string => req.user!.id

export function registerAccountRoutes(app: FastifyInstance): void {
  app.get('/api/v1/instance', async () => {
    const rows = await app.db
      .select()
      .from(instanceSettings)
      .where(inArray(instanceSettings.key, ['instance_name', 'public_url']))
    const nameSetting = rows.find((row) => row.key === 'instance_name')?.value as { name?: string } | undefined
    const urlSetting = rows.find((row) => row.key === 'public_url')?.value as { url?: string } | undefined
    return {
      name: nameSetting?.name ?? process.env.GF_INSTANCE_NAME ?? 'Gfloge',
      publicUrl: urlSetting?.url ?? null,
    }
  })

  app.patch('/api/v1/admin/instance', async (req, reply) => {
    const body = req.body as { name?: unknown; publicUrl?: unknown }
    const name = typeof body?.name === 'string' ? body.name.trim() : undefined
    if (name !== undefined && (!name || name.length > 80)) {
      return reply.code(400).send({ error: { code: 'validation', message: 'Instance name must be 1 to 80 characters.' } })
    }

    let publicUrl: string | null | undefined
    if (body?.publicUrl !== undefined) {
      if (body.publicUrl === null || (typeof body.publicUrl === 'string' && body.publicUrl.trim() === '')) {
        publicUrl = null
      } else if (typeof body.publicUrl === 'string') {
        try {
          const parsed = new URL(body.publicUrl.trim())
          if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('protocol')
          parsed.search = ''
          parsed.hash = ''
          publicUrl = parsed.toString().replace(/\/+$/, '')
        } catch {
          return reply.code(400).send({
            error: { code: 'validation', message: 'Public URL must be a full http:// or https:// address.' },
          })
        }
      } else {
        return reply.code(400).send({
          error: { code: 'validation', message: 'Public URL must be a full http:// or https:// address.' },
        })
      }
    }

    if (name === undefined && publicUrl === undefined) {
      return reply.code(400).send({ error: { code: 'validation', message: 'Nothing to update.' } })
    }

    if (name !== undefined) {
      await app.db.insert(instanceSettings).values({ key: 'instance_name', value: { name }, updatedBy: userId(req) }).onConflictDoUpdate({ target: instanceSettings.key, set: { value: { name }, updatedBy: userId(req), updatedAt: new Date() } })
      await app.db.insert(auditLog).values({ actorUserId: userId(req), action: 'instance_name_changed', subject: name })
    }
    if (publicUrl !== undefined) {
      if (publicUrl === null) {
        await app.db.delete(instanceSettings).where(eq(instanceSettings.key, 'public_url'))
      } else {
        await app.db.insert(instanceSettings).values({ key: 'public_url', value: { url: publicUrl }, updatedBy: userId(req) }).onConflictDoUpdate({ target: instanceSettings.key, set: { value: { url: publicUrl }, updatedBy: userId(req), updatedAt: new Date() } })
      }
      await app.db.insert(auditLog).values({ actorUserId: userId(req), action: 'instance_url_changed', subject: publicUrl ?? 'cleared' })
    }

    const current = (await app.db.select().from(instanceSettings).where(inArray(instanceSettings.key, ['instance_name', 'public_url'])))
    const currentName = current.find((row) => row.key === 'instance_name')?.value as { name?: string } | undefined
    const currentUrl = current.find((row) => row.key === 'public_url')?.value as { url?: string } | undefined
    return {
      name: currentName?.name ?? process.env.GF_INSTANCE_NAME ?? 'Gfloge',
      publicUrl: currentUrl?.url ?? null,
    }
  })

  app.get('/api/v1/me/preferences', async (req) => {
    const row = (await app.db.select().from(users).where(eq(users.id, userId(req))).limit(1))[0]!
    return {
      preferences: {
        displayName: row.displayName,
        email: row.email,
        units: row.units,
        timezoneDisplay: row.timezoneDisplay,
        themeOverride: row.themeOverride ?? 'system',
        notificationPrefs: row.notificationPrefs,
      },
    }
  })

  app.patch('/api/v1/me/preferences', async (req, reply) => {
    const parsed = preferencesSchema.safeParse(req.body)
    if (!parsed.success) return reply.code(400).send({ error: { code: 'validation', message: parsed.error.issues[0]?.message ?? 'Check your preferences.' } })
    const v = parsed.data
    await app.db.update(users).set({
      ...(v.displayName !== undefined ? { displayName: v.displayName } : {}),
      ...(v.units !== undefined ? { units: v.units } : {}),
      ...(v.timezoneDisplay !== undefined ? { timezoneDisplay: v.timezoneDisplay } : {}),
      ...(v.themeOverride !== undefined ? { themeOverride: v.themeOverride } : {}),
      ...(v.notificationPrefs !== undefined ? { notificationPrefs: v.notificationPrefs } : {}),
      updatedAt: new Date(),
    }).where(eq(users.id, userId(req)))
    return { ok: true }
  })

  app.post('/api/v1/me/password', async (req, reply) => {
    const parsed = changePasswordSchema.safeParse(req.body)
    if (!parsed.success) return reply.code(400).send({ error: { code: 'validation', message: parsed.error.issues[0]?.message ?? 'Check the password fields.' } })
    const row = (await app.db.select().from(users).where(eq(users.id, userId(req))).limit(1))[0]!
    if (!(await verifyPassword(parsed.data.currentPassword, row.passwordHash))) {
      return reply.code(400).send({ error: { code: 'current_password', message: 'The current password does not match this account.' } })
    }
    const passwordHash = await hashPassword(parsed.data.newPassword)
    await app.db.update(users).set({ passwordHash, updatedAt: new Date() }).where(eq(users.id, row.id))
    // A normal password change also invalidates any pending reset links.
    await app.db.delete(passwordResets).where(eq(passwordResets.userId, row.id))
    // Revoke every session, including current, then clear its cookie.
    await app.db.delete(sessions).where(eq(sessions.userId, row.id))
    reply.clearCookie(SESSION_COOKIE, { path: '/' })
    await app.db.insert(auditLog).values({ actorUserId: row.id, action: 'password_changed', subject: row.email })
    return { ok: true, signedOut: true }
  })

  app.delete('/api/v1/me', async (req, reply) => {
    const body = req.body as { password?: unknown } | undefined
    const password = typeof body?.password === 'string' ? body.password : ''
    const row = (await app.db.select().from(users).where(eq(users.id, userId(req))).limit(1))[0]!
    if (!(await verifyPassword(password, row.passwordHash))) {
      return reply.code(400).send({ error: { code: 'current_password', message: 'Enter your current password to delete your account.' } })
    }
    await app.db.delete(users).where(eq(users.id, row.id))
    reply.clearCookie(SESSION_COOKIE, { path: '/' })
    return { ok: true }
  })

  // Admin user management. Admin cannot access logbook content, only account metadata.
  app.get('/api/v1/admin/users', async () => {
    const rows = await app.db.select({ id: users.id, email: users.email, displayName: users.displayName, role: users.role, deactivatedAt: users.deactivatedAt, createdAt: users.createdAt }).from(users).orderBy(users.createdAt)
    return { users: rows }
  })

  app.post('/api/v1/admin/users', async (req, reply) => {
    const body = req.body as { email?: unknown; displayName?: unknown; password?: unknown; role?: unknown }
    const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : ''
    const displayName = typeof body?.displayName === 'string' ? body.displayName.trim() : ''
    const password = typeof body?.password === 'string' ? body.password : ''
    const role = body?.role === 'admin' ? 'admin' : 'user'
    if (!email.includes('@') || !displayName || password.length < 10) {
      return reply.code(400).send({ error: { code: 'validation', message: 'Enter a valid email, name, and password of at least 10 characters.' } })
    }
    const passwordHash = await hashPassword(password)
    try {
      const [created] = await app.db.insert(users).values({ email, displayName, passwordHash, role }).returning({ id: users.id, email: users.email, displayName: users.displayName, role: users.role, createdAt: users.createdAt })
      await app.db.insert(auditLog).values({ actorUserId: userId(req), action: 'user_created', subject: email })
      return { user: created }
    } catch {
      return reply.code(409).send({ error: { code: 'duplicate_email', message: 'That email already belongs to an account.' } })
    }
  })

  app.patch('/api/v1/admin/users/:id', async (req, reply) => {
    const id = String((req.params as Record<string, string>).id)
    if (id === userId(req)) return reply.code(400).send({ error: { code: 'self_change', message: 'Use profile settings to change your own account.' } })
    const body = req.body as { deactivated?: unknown; role?: unknown }
    const row = (await app.db.select().from(users).where(eq(users.id, id)).limit(1))[0]
    if (!row) return reply.code(404).send({ error: { code: 'not_found', message: 'No user with that id.' } })
    const deactivated = typeof body?.deactivated === 'boolean' ? body.deactivated : row.deactivatedAt !== null
    const role = body?.role === 'admin' || body?.role === 'user' ? body.role : row.role
    await app.db.update(users).set({ deactivatedAt: deactivated ? (row.deactivatedAt ?? new Date()) : null, role, updatedAt: new Date() }).where(eq(users.id, id))
    if (deactivated) await app.db.delete(sessions).where(eq(sessions.userId, id))
    await app.db.insert(auditLog).values({ actorUserId: userId(req), action: deactivated ? 'user_deactivated' : 'user_updated', subject: row.email })
    return { ok: true }
  })

  app.patch('/api/v1/admin/providers/:id', async (req, reply) => {
    const providerId = String((req.params as Record<string, string>).id)
    const body = req.body as { enabled?: unknown }
    if (typeof body?.enabled !== 'boolean') return reply.code(400).send({ error: { code: 'validation', message: 'Choose whether this provider is enabled.' } })
    await app.db.insert(providerState).values({ providerId, enabled: body.enabled }).onConflictDoUpdate({ target: providerState.providerId, set: { enabled: body.enabled } })
    await app.db.insert(auditLog).values({ actorUserId: userId(req), action: 'provider_enabled_changed', subject: `${providerId}:${body.enabled}` })
    return { ok: true }
  })

  app.post('/api/v1/admin/providers/:id/test', async (req, reply) => {
    const providerId = String((req.params as Record<string, string>).id)
    const status = (await app.providers.statusSnapshot()).find((provider) => provider.id === providerId)
    if (!status) return reply.code(404).send({ ok: false, status: 'unknown_provider', message: 'No provider adapter exists for this identifier.' })
    if (providerId === 'demo') return { ok: true, status: 'ready', message: 'Demo dataset is bundled and ready.' }
    if (providerId === 'ryanair') return { ok: true, status: 'ready', message: 'Ryanair’s public timetable needs no credentials.' }
    if (providerId === 'travelrisk') {
      const credentials = await app.providers.credentials(providerId)
      const { testTravelRiskConnection } = await import('../providers/travelrisk.js')
      return testTravelRiskConnection(credentials?.apiKey ?? credentials?.secret ?? null)
    }
    if (providerId === 'serpapi') {
      const credentials = await app.providers.credentials(providerId)
      const { testSerpApiConnection } = await import('../providers/serpapi.js')
      return testSerpApiConnection(credentials?.apiKey ?? credentials?.secret ?? null)
    }
    if (providerId === 'adsb.lol') {
      const credentials = await app.providers.credentials(providerId)
      const { testAdsbLolConnection } = await import('../providers/adsblol.js')
      return testAdsbLolConnection(credentials?.apiKey ?? credentials?.secret ?? null)
    }
    if (providerId === 'adsbdb') {
      const { testAdsbdbConnection } = await import('../providers/adsbdb.js')
      return testAdsbdbConnection()
    }
    if (providerId === 'opensky') {
      const credentials = await app.providers.credentials(providerId)
      const { testOpenSkyConnection } = await import('../providers/opensky.js')
      return testOpenSkyConnection(
        credentials?.clientId && credentials?.clientSecret
          ? { clientId: credentials.clientId, clientSecret: credentials.clientSecret }
          : null
      )
    }
    if (providerId !== 'airlabs') {
      return { ok: false, status: 'adapter_unavailable', message: `${status.displayName} adapter is not implemented. Credentials are stored but no connection was attempted.` }
    }
    const credentials = await app.providers.credentials(providerId)
    if (!credentials?.secret && !credentials?.apiKey) {
      return { ok: false, status: 'unconfigured', message: 'No API key is configured for AirLabs.' }
    }
    const apiKey = credentials.apiKey ?? credentials.secret
    try {
      const response = await fetch('https://airlabs.co/api/v9/airlines?iata_code=AA&limit=1&api_key=' + encodeURIComponent(apiKey), {
        signal: AbortSignal.timeout(8_000),
        headers: { accept: 'application/json' },
      })
      if (response.status === 401 || response.status === 403) {
        return { ok: false, status: 'invalid_credentials', message: `AirLabs rejected the configured key (HTTP ${response.status}).` }
      }
      if (response.status === 429) {
        return { ok: false, status: 'rate_limited', message: 'AirLabs rate limit reached. Try again later.' }
      }
      if (!response.ok) {
        return { ok: false, status: 'provider_error', message: `AirLabs returned HTTP ${response.status}.` }
      }
      const body = await response.json() as { response?: unknown[]; error?: { message?: string } }
      if (body.error?.message) {
        return { ok: false, status: 'provider_error', message: `AirLabs returned an error: ${body.error.message}` }
      }
      return { ok: true, status: 'ready', message: 'AirLabs credentials are valid and the provider responded successfully.' }
    } catch (cause) {
      const timeout = cause instanceof Error && (cause.name === 'TimeoutError' || cause.name === 'AbortError')
      return { ok: false, status: timeout ? 'timeout' : 'unreachable', message: timeout ? 'AirLabs did not respond within 8 seconds.' : 'AirLabs could not be reached.' }
    }
  })
}
