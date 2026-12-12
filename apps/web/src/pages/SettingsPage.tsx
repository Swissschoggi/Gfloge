import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../api/client'
import type { UserPreferences } from '@gfloge/shared'
import { useMe } from '../components/RequireAuth'
import { ProviderSettings } from '../components/ProviderSettings'

const TABS = [
  { key: 'profile', label: 'Profile' },
  { key: 'notifications', label: 'Notifications' },
  { key: 'calendar', label: 'Calendar' },
  { key: 'users', label: 'Users' },
  { key: 'providers', label: 'Data sources' },
  { key: 'instance', label: 'Instance' },
  { key: 'historical', label: 'Historical data' },
  { key: 'reference', label: 'Reference data' },
] as const

export function SettingsPage() {

  const [params] = useSearchParams()
  const requested = params.get('tab') ?? 'profile'
  const me = useMe()
  const isAdmin = me.data?.me?.role === 'admin'
  const visible = TABS.filter((tab) => ['profile', 'calendar', 'notifications', 'reference'].includes(tab.key) || isAdmin)
  const active = visible.some((tab) => tab.key === requested) ? requested : 'profile'
  return (
    <div className="page settings-page">

      <header className="settings-heading">
        <div><p className="eyebrow">Settings</p><h1>Settings</h1></div>
        <p>Personal display preferences and instance administration.</p>
      </header>
      <div className="settings-workspace">
      <nav className="settings-index" aria-label="Settings sections">
        {visible.map((tab) => <Link key={tab.key} to={`?tab=${tab.key}`} aria-current={active === tab.key ? 'page' : undefined}><span>{tab.label}</span><span aria-hidden="true">→</span></Link>)}
      </nav>
      <section className="settings-content" aria-labelledby="settings-section-title">
        <header><h2 id="settings-section-title">{TABS.find((tab) => tab.key === active)?.label ?? 'Settings section'}</h2></header>
      {active === 'profile' && <ProfileSettings />}
      {active === 'calendar' && <CalendarSettings />}
      {active === 'notifications' && <NotificationSettings />}
      {active === 'users' && isAdmin && <UserSettings />}
      {active === 'providers' && isAdmin && <ProviderSettings />}
      {active === 'instance' && isAdmin && <InstanceSettings />}
      {active === 'historical' && <HistoricalData />}
      {active === 'reference' && <ReferenceData />}
      </section>
      </div>
    </div>
  )
}

function ProfileSettings() {
  const queryClient = useQueryClient()
  const prefs = useQuery({
    queryKey: ['preferences'],
    queryFn: () => api.get<{ preferences: UserPreferences & { email: string; displayName: string } }>('/api/v1/me/preferences'),
  })
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [units, setUnits] = useState<'km' | 'mi'>('km')
  const [timezoneDisplay, setTimezoneDisplay] = useState<'airport' | 'local' | 'utc'>('airport')
  const [themeOverride, setThemeOverride] = useState<'system' | 'day' | 'night'>('system')
  const [delays, setDelays] = useState(true)
  const [gates, setGates] = useState(true)
  const [cancellations, setCancellations] = useState(true)

  useEffect(() => {
    const p = prefs.data?.preferences
    if (!p) return
    setName(p.displayName)
    setUnits(p.units)
    setTimezoneDisplay(p.timezoneDisplay)
    setThemeOverride(p.themeOverride)
    setDelays(p.notificationPrefs.delays)
    setGates(p.notificationPrefs.gates)
    setCancellations(p.notificationPrefs.cancellations)
  }, [prefs.data])

  const save = useMutation({
    mutationFn: () =>
      api.patch('/api/v1/me/preferences', {
        displayName: name,
        units,
        timezoneDisplay,
        themeOverride,
        notificationPrefs: { delays, gates, cancellations },
      }),
    onSuccess: () => {
      setMessage('Preferences saved.')
      setError(null)
      localStorage.setItem('gfloge-timezone-display', timezoneDisplay)
      localStorage.setItem('gfloge-units', units)
      if (themeOverride !== 'system') {
        document.documentElement.dataset.theme = themeOverride
        localStorage.setItem('gfloge-theme', themeOverride)
      } else {
        localStorage.removeItem('gfloge-theme')
      }
      void queryClient.invalidateQueries({ queryKey: ['preferences'] })
    },
    onError: (cause) => setError((cause as Error).message),
  })

  const password = useMutation({
    mutationFn: (values: { currentPassword: string; newPassword: string }) => api.post<{ signedOut: boolean }>('/api/v1/me/password', values),
    onSuccess: () => {
      setMessage('Password changed. Sign in again with the new password.')
      void api.post('/api/v1/auth/logout').catch(() => {})
      setTimeout(() => window.location.assign('/signin'), 500)
    },
    onError: (cause) => setError((cause as Error).message),
  })

  const deleteAccount = useMutation({
    mutationFn: (plain: string) => api.delete('/api/v1/me', { password: plain }),
    onSuccess: () => window.location.assign('/signin'),
    onError: (cause) => setError((cause as Error).message),
  })

  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')

  if (prefs.isPending) return <div className="data-panel"><p>Loading preferences…</p></div>
  if (prefs.isError) return <div role="alert" className="form-error">Could not load preferences: {(prefs.error as Error).message}</div>

  function changePassword(event: FormEvent) {
    event.preventDefault()
    setError(null)
    password.mutate({ currentPassword, newPassword })
  }

  return (
    <div className="settings-stack">
      <form className="data-panel" onSubmit={(event) => { event.preventDefault(); save.mutate() }}>
        <h2 className="data-panel__title">Profile and display</h2>
        <div className="field">
          <label htmlFor="pref-name">Display name</label>
          <input id="pref-name" className="input" value={name} onChange={(event) => setName(event.target.value)} required maxLength={80} />
        </div>
        <div className="field">
          <label htmlFor="pref-email">Email</label>
          <input id="pref-email" className="input" value={prefs.data.preferences.email} readOnly />
        </div>
        <div className="field">
          <label htmlFor="pref-units">Distance units</label>
          <select id="pref-units" className="select" value={units} onChange={(event) => setUnits(event.target.value as 'km' | 'mi')}>
            <option value="km">Kilometres</option>
            <option value="mi">Miles</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="pref-zone">Time display</label>
          <select id="pref-zone" className="select" value={timezoneDisplay} onChange={(event) => setTimezoneDisplay(event.target.value as typeof timezoneDisplay)}>
            <option value="airport">Airport local time</option>
            <option value="local">My device time</option>
            <option value="utc">UTC</option>
          </select>
          <p className="hint">Flight schedule values remain stored in UTC; this changes how they are displayed.</p>
        </div>
        <div className="field">
          <label htmlFor="pref-theme">Theme</label>
          <select id="pref-theme" className="select" value={themeOverride} onChange={(event) => setThemeOverride(event.target.value as typeof themeOverride)}>
            <option value="system">Follow system</option>
            <option value="day">Chart Room</option>
            <option value="night">Deep Chart</option>
          </select>
        </div>
        <fieldset className="field">
          <legend>Notification preferences</legend>
          <p className="hint">Applies when a provider reports updates.</p>
          <label className="check-row">
            <input type="checkbox" checked={delays} onChange={(event) => setDelays(event.target.checked)} />
            Delay changes
          </label>
          <label className="check-row">
            <input type="checkbox" checked={gates} onChange={(event) => setGates(event.target.checked)} />
            Gate changes
          </label>
          <label className="check-row">
            <input type="checkbox" checked={cancellations} onChange={(event) => setCancellations(event.target.checked)} />
            Cancellations and diversions
          </label>
        </fieldset>
        {message && <p role="status" className="form-note">{message}</p>}
        {error && <p role="alert" className="form-error">{error}</p>}
        <button className="btn" type="submit" disabled={save.isPending}>
          {save.isPending ? 'Saving…' : 'Save preferences'}
        </button>
      </form>

      <form className="data-panel" onSubmit={(event) => void changePassword(event)}>
        <h2 className="data-panel__title">Change password</h2>
        <div className="field">
          <label htmlFor="cur-pw">Current password</label>
          <input id="cur-pw" className="input" type="password" autoComplete="current-password" value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} required />
        </div>
        <div className="field">
          <label htmlFor="new-pw">New password</label>
          <input id="new-pw" className="input" type="password" autoComplete="new-password" minLength={10} value={newPassword} onChange={(event) => setNewPassword(event.target.value)} required />
          <p className="hint">At least 10 characters.</p>
        </div>
        <button className="btn-outline" type="submit" disabled={password.isPending}>Change password</button>
      </form>

      <DeleteAccount onDelete={(plain) => deleteAccount.mutate(plain)} pending={deleteAccount.isPending} />
    </div>
  )
}


function CalendarSettings() {
  const [token, setToken] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const generate = useMutation({
    mutationFn: () => api.post<{ token: string; url: string }>('/api/v1/calendar/feed'),
    onSuccess: (data) => { setToken(data.token); setMessage('Calendar feed created. Copy the URL now; it will not be shown again.'); setError(null) },
    onError: (e) => setError((e as Error).message),
  })
  const revoke = useMutation({
    mutationFn: () => api.delete('/api/v1/calendar/feed'),
    onSuccess: () => { setToken(null); setMessage('Calendar feed revoked.'); setError(null) },
    onError: (e) => setError((e as Error).message),
  })
  async function copy() {
    if (!token) return
    try { await navigator.clipboard.writeText(`${window.location.origin}/api/v1/calendar/${token}.ics`); setMessage('Copied to clipboard.') }
    catch { setError('Could not copy. Copy manually.') }
  }
  return (
    <div className="data-panel">
      <h2 className="data-panel__title">Calendar subscription</h2>
      <p className="form-note">Generate a private, subscribable .ics feed for upcoming flights. Anyone with the URL can access it. It exposes flight numbers, airports, times, status and trip names, but not booking references, seats or private notes.</p>
      <div className="actions-row">
        <button className="btn" type="button" disabled={generate.isPending} onClick={() => generate.mutate()}>
          {generate.isPending ? 'Generating…' : token ? 'Regenerate URL' : 'Generate URL'}
        </button>
        {token && <button className="btn-outline" type="button" onClick={() => void copy()}>Copy URL</button>}
        {token && <button className="btn-danger" type="button" disabled={revoke.isPending} onClick={() => revoke.mutate()}>Revoke</button>}
      </div>
      {token && <p className="form-note" role="status">Feed URL: {window.location.origin}/api/v1/calendar/{token}.ics</p>}
      {message && <p role="status" className="form-note">{message}</p>}
      {error && <p role="alert" className="form-error">{error}</p>}
    </div>
  )
}


type PushDevice = {
  id: string
  endpoint: string
  userAgent: string | null
  createdAt: string
  lastUsedAt: string | null
  failureCount: number
}

function describeDevice(userAgent: string | null): string {
  if (!userAgent) return 'Unknown browser'
  const browser = /Edg\//.test(userAgent) ? 'Edge'
    : /OPR\//.test(userAgent) ? 'Opera'
    : /Firefox\//.test(userAgent) ? 'Firefox'
    : /Chrome\//.test(userAgent) ? 'Chrome'
    : /Safari\//.test(userAgent) ? 'Safari'
    : 'Browser'
  const os = /Android/.test(userAgent) ? 'Android'
    : /iPhone|iPad|iPod/.test(userAgent) ? 'iOS'
    : /Windows/.test(userAgent) ? 'Windows'
    : /Mac OS X/.test(userAgent) ? 'macOS'
    : /Linux/.test(userAgent) ? 'Linux'
    : ''
  return os ? `${browser} on ${os}` : browser
}

function NotificationSettings() {
  const queryClient = useQueryClient()
  const [supported] = useState(() => 'serviceWorker' in navigator && 'PushManager' in window)
  const [permission, setPermission] = useState(() => (supported ? Notification.permission : 'unsupported'))
  const [currentEndpoint, setCurrentEndpoint] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const vapid = useQuery({ queryKey: ['vapid'], queryFn: () => api.get<{ publicKey: string }>('/api/v1/push/vapid-public-key'), enabled: supported })
  const devices = useQuery({
    queryKey: ['push-devices'],
    queryFn: () => api.get<{ subscriptions: PushDevice[] }>('/api/v1/push/subscriptions'),
  })

  useEffect(() => {
    if (!supported) return
    let cancelled = false
    navigator.serviceWorker.ready
      .then((registration) => registration.pushManager.getSubscription())
      .then((subscription) => { if (!cancelled) setCurrentEndpoint(subscription?.endpoint ?? null) })
      .catch(() => {})
    return () => { cancelled = true }
  }, [supported])

  function refreshDevices() {
    void queryClient.invalidateQueries({ queryKey: ['push-devices'] })
  }

  const revoke = useMutation({
    mutationFn: (device: PushDevice) => api.delete(`/api/v1/push/subscriptions/${device.id}`),
    onSuccess: async (_result, device) => {
      setError(null)
      if (device.endpoint === currentEndpoint) {
        try {
          const registration = await navigator.serviceWorker.ready
          const subscription = await registration.pushManager.getSubscription()
          await subscription?.unsubscribe()
        } catch {
          // The row is gone on the server either way.
        }
        setCurrentEndpoint(null)
      }
      setMessage('Device revoked. It will no longer receive notifications.')
      refreshDevices()
    },
    onError: (cause) => setError((cause as Error).message),
  })

  async function enable() {
    setError(null); setMessage(null)
    if (!supported) { setError('Push notifications are not supported in this browser.'); return }
    try {
      const perm = await Notification.requestPermission()
      setPermission(perm)
      if (perm !== 'granted') { setError('Permission was not granted.'); return }
      const registration = await navigator.serviceWorker.ready
      const subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: vapid.data!.publicKey })
      const json = subscription.toJSON()
      await api.post('/api/v1/push/subscriptions', { endpoint: json.endpoint, keys: json.keys, userAgent: navigator.userAgent })
      setCurrentEndpoint(json.endpoint ?? null)
      setMessage('This device is subscribed.')
      refreshDevices()
    } catch (cause) { setError((cause as Error).message) }
  }

  async function disable() {
    setError(null); setMessage(null)
    try {
      const registration = await navigator.serviceWorker.ready
      const subscription = await registration.pushManager.getSubscription()
      if (subscription) {
        await api.delete('/api/v1/push/subscriptions', { endpoint: subscription.endpoint })
        await subscription.unsubscribe()
      }
      setCurrentEndpoint(null)
      setMessage('This device is unsubscribed.')
      refreshDevices()
    } catch (cause) { setError((cause as Error).message) }
  }

  async function test() {
    setError(null); setMessage(null)
    try {
      const result = await api.post<{ sent: number }>('/api/v1/push/test')
      setMessage(`Sent ${result.sent} test notification(s).`)
    } catch (cause) { setError((cause as Error).message) }
  }

  const deviceCount = devices.data?.subscriptions.length ?? 0

  return (
    <div className="settings-stack">
      <div className="data-panel">
        <h2 className="data-panel__title">Push notifications</h2>
        <p className="form-note">Opt in to web push notifications for flight changes. Permission is requested only when you enable.</p>
        {!supported && <p role="alert" className="form-error">Push notifications are not supported in this browser.</p>}
        {supported && <p className="form-note">Permission: {permission}</p>}
        <div className="actions-row" style={{ marginTop: 0 }}>
          <button className="btn" type="button" disabled={!supported || permission === 'denied' || vapid.isPending} onClick={() => void enable()}>Enable on this device</button>
          <button className="btn-outline" type="button" disabled={!supported} onClick={() => void disable()}>Disable on this device</button>
          <button className="btn-outline" type="button" disabled={deviceCount === 0} onClick={() => void test()}>Send test</button>
        </div>
        {permission === 'denied' && <p role="alert" className="form-error">Permission denied. Enable notifications in browser settings.</p>}
        {message && <p role="status" className="form-note">{message}</p>}
        {error && <p role="alert" className="form-error">{error}</p>}
      </div>

      <div className="data-panel">
        <h2 className="data-panel__title">Subscribed devices</h2>
        <p className="form-note">Every browser that can receive notifications for this account. Revoke a device you no longer use.</p>
        {devices.isPending && <div className="skeleton skeleton-card" aria-busy="true" />}
        {devices.isError && <p role="alert" className="form-error">Could not load subscribed devices. {(devices.error as Error).message}</p>}
        {devices.data && deviceCount === 0 && <p className="form-note">No devices are subscribed.</p>}
        {devices.data && deviceCount > 0 && (
          <ul className="device-list">
            {devices.data.subscriptions.map((device) => (
              <li key={device.id} className="device-row">
                <div className="device-row__body">
                  <span className="device-row__name">
                    {describeDevice(device.userAgent)}
                    {device.endpoint === currentEndpoint && <span className="tag">This device</span>}
                  </span>
                  <small>
                    Added {new Date(device.createdAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}
                    {device.lastUsedAt ? ` · last used ${new Date(device.lastUsedAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}` : ' · not used yet'}
                  </small>
                </div>
                <button
                  type="button"
                  className="btn-quiet-danger"
                  disabled={revoke.isPending && revoke.variables?.id === device.id}
                  onClick={() => revoke.mutate(device)}
                  aria-label={`Revoke notifications for ${describeDevice(device.userAgent)}`}
                >
                  Revoke
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}

function DeleteAccount({ onDelete, pending }: { onDelete: (password: string) => void; pending: boolean }) {
  const [password, setPassword] = useState('')
  const dialogRef = useRef<HTMLDialogElement>(null)

  function submit(event: FormEvent) {
    event.preventDefault()
    onDelete(password)
    dialogRef.current?.close()
  }

  return (
    <section className="data-panel">
      <h2 className="data-panel__title">Privacy and account</h2>
      <p className="form-note">Deleting your account permanently removes your personal logbook, notes, follows, and trips. The instance owner still has host-level database access.</p>
      <p className="form-note">Download a complete JSON copy of your account first. The export stays available until the account is deleted.</p>
      <div className="actions-row" style={{ marginTop: 0 }}>
        <a className="btn-outline" href="/api/v1/export/account.json" download>
          Download all my data
        </a>
        <button className="btn-outline btn-outline--danger" type="button" onClick={() => dialogRef.current?.showModal()}>
          Delete account
        </button>
      </div>
      <dialog ref={dialogRef} className="confirm-dialog" aria-labelledby="delete-account-title">
        <form onSubmit={submit}>
          <h2 id="delete-account-title">Delete your account?</h2>
          <p>This cannot be undone. Confirm with your password to delete your logbook, notes, follows and trips.</p>
          <p><a href="/api/v1/export/account.json" download>Download my data first</a> if you want a copy.</p>
          <div className="field">
            <label htmlFor="delete-password">Password</label>
            <input id="delete-password" className="input" type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} required />
          </div>
          <div className="actions-row">
            <button className="btn-outline" type="button" onClick={() => dialogRef.current?.close()}>Keep account</button>
            <button className="btn-danger" type="submit" disabled={pending}>{pending ? 'Deleting…' : 'Delete my account'}</button>
          </div>
        </form>
      </dialog>
    </section>
  )
}

function UserSettings() {
  const users = useQuery({
    queryKey: ['admin-users'],
    queryFn: () => api.get<{ users: AdminUser[] }>('/api/v1/admin/users'),
  })
  const queryClient = useQueryClient()
  const update = useMutation({
    mutationFn: ({ id, deactivated }: { id: string; deactivated: boolean }) => api.patch(`/api/v1/admin/users/${id}`, { deactivated }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['admin-users'] }),
  })

  if (users.isPending) return <div className="data-panel"><p>Loading users…</p></div>
  if (users.isError) return <div role="alert" className="form-error">{(users.error as Error).message}</div>

  return (
    <div className="settings-stack">
      <AddUserForm />
      <div className="data-panel">
        <h2 className="data-panel__title">Instance users</h2>
        <ul className="explore-list">
          {users.data.users.map((user) => (
            <li key={user.id} className="admin-user">
              <span>
                <strong>{user.displayName}</strong>
                <small>{user.email} · {user.role} · {user.deactivatedAt ? 'deactivated' : 'active'}</small>
              </span>
              <button className="btn-outline" type="button" onClick={() => update.mutate({ id: user.id, deactivated: !user.deactivatedAt })}>
                {user.deactivatedAt ? 'Reactivate' : 'Deactivate'}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}

type AdminUser = { id: string; email: string; displayName: string; role: string; deactivatedAt: string | null; createdAt: string }

function AddUserForm() {
  const queryClient = useQueryClient()
  const [error, setError] = useState<string | null>(null)
  const [email, setEmail] = useState('')
  const [name, setName] = useState('')
  const [password, setPassword] = useState('')
  const [role, setRole] = useState<'user' | 'admin'>('user')
  const create = useMutation({
    mutationFn: () => api.post('/api/v1/admin/users', { email, displayName: name, password, role }),
    onSuccess: () => {
      setEmail('')
      setName('')
      setPassword('')
      void queryClient.invalidateQueries({ queryKey: ['admin-users'] })
    },
    onError: (cause) => setError((cause as Error).message),
  })

  return (
    <form
      className="data-panel"
      onSubmit={(event) => {
        event.preventDefault()
        setError(null)
        create.mutate()
      }}
    >
      <h2 className="data-panel__title">Add user</h2>
      <div className="field">
        <label htmlFor="user-name">Name</label>
        <input id="user-name" className="input" required value={name} onChange={(event) => setName(event.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="user-email">Email</label>
        <input id="user-email" className="input" type="email" required value={email} onChange={(event) => setEmail(event.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="user-pw">Temporary password</label>
        <input id="user-pw" className="input" type="password" minLength={10} required value={password} onChange={(event) => setPassword(event.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="user-role">Role</label>
        <select id="user-role" className="select" value={role} onChange={(event) => setRole(event.target.value as typeof role)}>
          <option value="user">User</option>
          <option value="admin">Admin</option>
        </select>
      </div>
      {error && <p className="form-error" role="alert">{error}</p>}
      <button className="btn" type="submit" disabled={create.isPending}>Create user</button>
    </form>
  )
}

// ProviderSettings is now imported from components/ProviderSettings.tsx

type HistoricalDataset = {
  id: string
  source: string
  title: string
  status: string
  sizeBytes: number | null
  diskBytes: number | null
  dateStart: string
  dateEnd: string
  license: string
  attribution: string
  progressBytes: number
  attempts: number
  error: string | null
  localPath: string | null
  installedAt: string | null
  lastAttemptAt: string | null
  lastVerifiedAt: string | null
  heartbeatAt: string | null
  lastCheckedAt: string | null
  nextExpectedAt: string | null
}

type HistoricalStatus = {
  summary: {
    installed: number
    available: number
    expected: number
    queued: number
    downloading: number
    verifying: number
    failed: number
    blocked: number
    missing: number
    stalled: number
    totalBytes: number
    coverage: Array<{ source: string; label: string; ranges: Array<{ start: string; end: string }> }>
  }
  policy: {
    autoInstall: boolean
    keepBtsMonths: number
    keepMrAirspaceQuarters: number
    diskBudgetBytes: number | null
  }
  catalog: { lastCheckedAt: string | null; errors: string[] }
  datasets: HistoricalDataset[]
}

function formatBytes(value: number): string {
  if (!value) return '0 MB'
  const mb = value / 1024 / 1024
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`
}

function HistoricalData() {
  const q = useQuery({
    queryKey: ['historical-status'],
    queryFn: () => api.get<HistoricalStatus>('/api/v1/historical/status'),
    refetchInterval: (query) => {
      const data = query.state.data as HistoricalStatus | undefined
      const active = data?.datasets.some((d) => d.status === 'queued' || d.status === 'downloading' || d.status === 'verifying')
      return active ? 1500 : 30_000
    },
  })
  const qc = useQueryClient()
  const install = useMutation({ mutationFn: (id: string) => api.post(`/api/v1/historical/datasets/${id}/download`), onSuccess: () => void qc.invalidateQueries({ queryKey: ['historical-status'] }), onError: () => void qc.invalidateQueries({ queryKey: ['historical-status'] }) })
  const remove = useMutation({ mutationFn: (id: string) => api.delete(`/api/v1/historical/datasets/${id}`), onSuccess: () => void qc.invalidateQueries({ queryKey: ['historical-status'] }) })
  const checkCatalog = useMutation({
    mutationFn: () => api.post('/api/v1/historical/catalog/check'),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['historical-status'] }),
  })
  if (q.isPending) return <div className="data-panel"><p>Loading dataset catalogue…</p></div>
  if (q.isError) return <div role="alert" className="form-error">Catalogue unavailable. {(q.error as Error).message}</div>
  const summary = q.data.summary
  const activeCount = summary.queued + summary.downloading + summary.verifying
  return (
    <div className="settings-stack">
      <div className="data-panel">
        <h2 className="data-panel__title">Historical coverage</h2>
        <p className="form-note">
          {summary.installed} installed · {formatBytes(summary.totalBytes)} on disk · {summary.available} available to download
          {activeCount > 0 ? ` · ${activeCount} in progress` : ''}
          {summary.expected > 0 ? ` · ${summary.expected} expected` : ''}
        </p>
        <p className="form-note">
          Catalog checked {q.data.catalog.lastCheckedAt ? new Date(q.data.catalog.lastCheckedAt).toLocaleString() : 'not yet'} ·{' '}
          <button type="button" className="quietlink" onClick={() => checkCatalog.mutate()} disabled={checkCatalog.isPending}>
            {checkCatalog.isPending ? 'Checking…' : 'Check for updates now'}
          </button>
        </p>
        {q.data.catalog.errors.map((error) => <p role="alert" className="form-error" key={error}>{error}</p>)}
        {summary.coverage.length > 0 ? (
          <div>
            {summary.coverage.map((entry) => (
              <div className="readout-row" key={entry.source}>
                <span className="readout-row__label">{entry.label}</span>
                <span className="readout-row__value">
                  {entry.ranges.map((range) => (range.start === range.end ? range.start : `${range.start} → ${range.end}`)).join(', ')}
                </span>
              </div>
            ))}
          </div>
        ) : <p className="form-note">No dataset is installed yet. Flight search will fall back to live sources and manual entry.</p>}
        {summary.failed > 0 && <p role="alert" className="form-error">{summary.failed} dataset{summary.failed === 1 ? '' : 's'} failed to download. Retry below.</p>}
        {summary.blocked > 0 && <p role="alert" className="form-error">{summary.blocked} dataset{summary.blocked === 1 ? ' is' : 's are'} blocked by the disk policy. Adjust the policy or free space, then retry below.</p>}
        {summary.missing > 0 && <p role="alert" className="form-error">{summary.missing} installed file{summary.missing === 1 ? ' is' : 's are'} missing. Download again below.</p>}
        {summary.stalled > 0 && <p role="status" className="form-note">{summary.stalled} download{summary.stalled === 1 ? '' : 's'} look stalled; the worker will resume {summary.stalled === 1 ? 'it' : 'them'} automatically.</p>}
        <p className="form-note">Downloads run in the worker, resume partial files, and are re-verified daily. The application works without any dataset.</p>
      </div>

      <HistoricalPolicyForm key={JSON.stringify(q.data.policy)} policy={q.data.policy} />

      <div className="data-panel">
        <h2 className="data-panel__title">Historical datasets</h2>
        <p className="form-note">Optional, large datasets stored outside the database. Install only the quarters or months you need. US DOT months are public-domain US domestic on-time records; MrAirspace quarters are global ADS-B observations.</p>
      </div>
      {q.data.datasets.map((dataset) => {
        const progress = dataset.sizeBytes ? Math.min(100, Math.round((dataset.progressBytes / dataset.sizeBytes) * 100)) : null
        const isBusy = dataset.status === 'queued' || dataset.status === 'downloading' || dataset.status === 'verifying'
        const canDownload = dataset.status === 'available' || dataset.status === 'failed' || dataset.status === 'missing' || dataset.status === 'blocked'
        return (
          <div className="data-panel" key={dataset.id}>
            <h3 className="data-panel__title">{dataset.title}</h3>
            <p className="form-note">{dataset.dateStart} to {dataset.dateEnd} · {dataset.sizeBytes ? `${Math.round(dataset.sizeBytes / 1024 / 1024)} MB` : 'size unknown'} · {dataset.license}</p>
            <p className="attribution">{dataset.attribution}</p>
            {dataset.status === 'queued' && (
              <p className="form-note" role="status">
                Queued. The worker starts it shortly.
                {dataset.lastAttemptAt && Date.now() - new Date(dataset.lastAttemptAt).getTime() > 120_000
                  ? ' If this stays queued, check that the Gfloge worker container is running.'
                  : ''}
              </p>
            )}
            {dataset.status === 'downloading' && (
              <p className="form-note" role="status">
                Downloading… {Math.round(dataset.progressBytes / 1024 / 1024)} MB of {dataset.sizeBytes ? Math.round(dataset.sizeBytes / 1024 / 1024) : '?'} MB
                {progress !== null ? ` (${progress}%)` : ' (progress unavailable)'}
                {dataset.attempts > 1 ? ` · attempt ${dataset.attempts}` : ''}
              </p>
            )}
            {dataset.status === 'verifying' && <p className="form-note" role="status">Verifying and installing…</p>}
            {dataset.status === 'expected' && <p className="form-note">Expected around {dataset.nextExpectedAt ? new Date(dataset.nextExpectedAt).toLocaleDateString() : 'a future release'}. No download is available yet.</p>}
            {dataset.status === 'failed' && <p role="alert" className="form-error">Download failed{dataset.attempts > 1 ? ` after ${dataset.attempts} attempts` : ''}: {dataset.error}</p>}
            {dataset.status === 'blocked' && <p role="alert" className="form-error">{dataset.error ?? 'Blocked by the disk policy.'}</p>}
            {dataset.status === 'missing' && <p role="alert" className="form-error">{dataset.error ?? 'The installed file is missing.'}</p>}
            {dataset.status === 'installed' && (
              <p className="form-note" role="status">
                Installed{dataset.diskBytes ? ` · ${formatBytes(dataset.diskBytes)}` : ''}
                {dataset.lastVerifiedAt ? ` · verified ${new Date(dataset.lastVerifiedAt).toLocaleDateString()}` : ' · waiting for verification'}
              </p>
            )}
            {isBusy && (
              <div className="progress-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress ?? undefined} aria-label="Dataset download progress">
                <span style={{ width: progress !== null ? `${progress}%` : '30%' }} className={progress === null ? 'progress-bar__indeterminate' : undefined} />
              </div>
            )}
            <div className="actions-row">
              {canDownload && (
                <button className="btn-outline" type="button" onClick={() => install.mutate(dataset.id)} disabled={install.isPending}>
                  {install.isPending ? 'Queueing…' : dataset.status === 'missing' ? 'Download again' : dataset.status === 'failed' || dataset.status === 'blocked' ? 'Retry download' : 'Download and install'}
                </button>
              )}
              {isBusy && <button className="btn-outline" type="button" disabled>{dataset.status === 'queued' ? 'Queued…' : dataset.status === 'verifying' ? 'Verifying…' : 'Downloading…'}</button>}
              {(dataset.status === 'installed' || dataset.status === 'missing') && (
                <button className="btn-outline btn-outline--danger" type="button" onClick={() => remove.mutate(dataset.id)} disabled={remove.isPending}>Remove dataset</button>
              )}
            </div>
          </div>
        )
      })}
    </div>
  )
}

function HistoricalPolicyForm({ policy }: { policy: HistoricalStatus['policy'] }) {
  const qc = useQueryClient()
  const save = useMutation({
    mutationFn: (payload: { autoInstall: boolean; keepBtsMonths: number; keepMrAirspaceQuarters: number; diskBudgetBytes: number | null }) =>
      api.put<{ policy: HistoricalStatus['policy'] }>('/api/v1/historical/policy', payload),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['historical-status'] }),
  })
  const gigabytes = policy.diskBudgetBytes ? Math.round(policy.diskBudgetBytes / (1024 * 1024 * 1024)) : 0

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const gb = Number(data.get('diskBudgetGb') ?? 0)
    save.mutate({
      autoInstall: data.get('autoInstall') === 'on',
      keepBtsMonths: Number(data.get('keepBtsMonths') ?? 0),
      keepMrAirspaceQuarters: Number(data.get('keepMrAirspaceQuarters') ?? 0),
      diskBudgetBytes: gb > 0 ? gb * 1024 * 1024 * 1024 : null,
    })
  }

  return (
    <form className="data-panel" onSubmit={submit}>
      <h2 className="data-panel__title">Download policy</h2>
      <p className="form-note">The worker applies policy changes within about 30 seconds. Pruning only removes cached archives; it never touches flights in your logbook.</p>
      <label className="check-row">
        <input type="checkbox" name="autoInstall" defaultChecked={policy.autoInstall} />
        Automatically download new datasets inside the keep window
      </label>
      <div className="manual-flight-fields">
        <div className="field">
          <label htmlFor="keep-bts">Keep BTS months</label>
          <input id="keep-bts" className="input" type="number" name="keepBtsMonths" min={0} max={120} defaultValue={policy.keepBtsMonths} />
          <small className="form-note">0 keeps every installed month.</small>
        </div>
        <div className="field">
          <label htmlFor="keep-quarters">Keep MrAirspace quarters</label>
          <input id="keep-quarters" className="input" type="number" name="keepMrAirspaceQuarters" min={0} max={40} defaultValue={policy.keepMrAirspaceQuarters} />
          <small className="form-note">0 keeps every installed quarter.</small>
        </div>
        <div className="field">
          <label htmlFor="disk-budget">Disk budget (GB)</label>
          <input id="disk-budget" className="input" type="number" name="diskBudgetGb" min={0} max={4096} step={1} defaultValue={gigabytes} />
          <small className="form-note">0 disables the soft budget. Free disk space is still checked.</small>
        </div>
      </div>
      {save.isError && <p role="alert" className="form-error">Could not save the policy: {(save.error as Error).message}</p>}
      {save.isSuccess && <p role="status" className="form-note">Policy saved. The worker will apply it shortly.</p>}
      <button className="btn-outline" type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save policy'}</button>
    </form>
  )
}

function InstanceSettings() {
  const queryClient = useQueryClient()
  const health = useQuery({ queryKey: ['health'], queryFn: () => api.get<{ ok: boolean; db: { ok: boolean; tables: string; migrations: string }; providers: Array<{ id: string; configured: boolean; status: string }>; seed: { demo: boolean } }>('/api/health') })
  const instance = useQuery({ queryKey: ['instance'], queryFn: () => api.get<{ name: string; publicUrl: string | null }>('/api/v1/instance') })
  const [name, setName] = useState('')
  const [publicUrl, setPublicUrl] = useState('')
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (!instance.data) return
    setName(instance.data.name)
    // The address in the admin's browser is the public address people use.
    setPublicUrl(instance.data.publicUrl ?? window.location.origin)
  }, [instance.data])
  const save = useMutation({
    mutationFn: (value: { name: string; publicUrl: string }) => api.patch('/api/v1/admin/instance', value),
    onSuccess: () => {
      setSaved(true)
      setError(null)
      void queryClient.invalidateQueries({ queryKey: ['instance'] })
    },
    onError: (cause) => {
      setSaved(false)
      setError((cause as Error).message)
    },
  })
  return (
    <div className="settings-stack">
      <form className="data-panel" onSubmit={(e) => { e.preventDefault(); if (name.trim()) save.mutate({ name: name.trim(), publicUrl: publicUrl.trim() }) }}>
        <h2 className="data-panel__title">Instance</h2>
        <div className="field">
          <label htmlFor="instance-name">Instance name</label>
          <input id="instance-name" className="input" maxLength={80} required value={name} onChange={(e) => { setName(e.target.value); setSaved(false) }} />
        </div>
        <div className="field">
          <label htmlFor="instance-url">Public URL</label>
          <input id="instance-url" className="input" type="url" inputMode="url" placeholder="https://flights.example.com" value={publicUrl} onChange={(e) => { setPublicUrl(e.target.value); setSaved(false) }} />
          <p className="hint">The address people use to reach Gfloge. Password reset links printed by the CLI use this, so the link opens on your real domain instead of localhost.</p>
        </div>
        {saved && <p role="status" className="form-note">Instance settings saved.</p>}
        {error && <p role="alert" className="form-error">{error}</p>}
        <button className="btn" type="submit" disabled={save.isPending || !name.trim()}>
          {save.isPending ? 'Saving…' : 'Save instance settings'}
        </button>
      </form>
      <div className="data-panel">
        <h2 className="data-panel__title">Instance health</h2>
        {health.isPending ? <p>Checking health…</p> : health.isError ? <p role="alert" className="form-error">Health check failed.</p> : (
          <>
            <p>Database: {health.data.db.ok ? 'connected' : 'unavailable'} · {health.data.db.tables} tables · {health.data.db.migrations}</p>
            <p>Demo mode: {health.data.seed.demo ? 'enabled' : 'disabled'}</p>
            <ul>{health.data.providers.map((p) => <li key={p.id}>{p.id}: {p.configured ? 'configured' : 'not configured'} · {p.status}</li>)}</ul>
          </>
        )}
        <p className="attribution">Admins run the host and may technically access database files. User interfaces enforce account-level isolation.</p>
      </div>
    </div>
  )
}

function ReferenceData() {
  const q = useQuery({ queryKey: ['reference-datasets'], queryFn: () => api.get<{ datasets: Array<{ key: string; name: string; description: string; source: string; license: string; attribution: string; status: string; version: string | null; recordCount: number | null; sizeBytes: number | null; installedAt: string | null; error: string | null }> }>('/api/v1/reference/datasets') })
  const qc = useQueryClient()
  const install = useMutation({ mutationFn: (key: string) => api.post(`/api/v1/reference/datasets/${key}/install`), onSuccess: () => void qc.invalidateQueries({ queryKey: ['reference-datasets'] }), onError: () => void qc.invalidateQueries({ queryKey: ['reference-datasets'] }) })
  if (q.isPending) return <div className="data-panel"><p>Loading reference data…</p></div>
  if (q.isError) return <div role="alert" className="form-error">Could not load reference data. {(q.error as Error).message}</div>
  return (
    <div className="settings-stack">
      <div className="data-panel">
        <h2 className="data-panel__title">Reference data</h2>
        <p className="form-note">Instance-wide lookup tables used for airline, airport and aircraft resolution. Separate from historical flight archives. Install Airports and Airlines first: the pickers stay nearly empty without them.</p>
      </div>
      {q.data.datasets.map((d) => (
        <div className="data-panel" key={d.key}>
          <h3 className="data-panel__title">{d.name}</h3>
          <p className="form-note">{d.description}</p>
          <p className="form-note">Source: {d.source} · {d.license} · Status: {d.status}</p>
          <p className="attribution">{d.attribution}</p>
          {d.recordCount !== null && <p className="form-note">Records: {d.recordCount.toLocaleString()}</p>}
          {d.installedAt && <p className="form-note">Installed: {new Date(d.installedAt).toLocaleString()}</p>}
          {d.error && <p role="alert" className="form-error">{d.error}</p>}
          <div className="actions-row">
            {d.status !== 'installed' && (
              <button className="btn" type="button" onClick={() => install.mutate(d.key)} disabled={install.isPending}>
                {install.isPending ? 'Installing…' : 'Install / update'}
              </button>
            )}
            {d.status === 'installed' && d.source !== 'seed' && (
              <button className="btn-outline" type="button" onClick={() => install.mutate(d.key)} disabled={install.isPending}>
                {install.isPending ? 'Updating…' : 'Update'}
              </button>
            )}
          </div>
        </div>
      ))}
    </div>
  )
}
