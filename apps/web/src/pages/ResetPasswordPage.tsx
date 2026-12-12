import { useEffect, useState, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router'
import { api, ApiError } from '../api/client'
import { Brand } from '../components/Brand'

export function ResetPasswordPage() {
  const [params] = useSearchParams()
  const [token] = useState(() => params.get('token') ?? '')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)

  useEffect(() => {
    document.title = 'Reset password · Gfloge'
    // The token is a bearer secret; keep it out of the address bar, history
    // and any Referer header after this first render.
    if (window.location.search) window.history.replaceState({}, '', '/reset-password')
  }, [])

  async function submit(event: FormEvent) {
    event.preventDefault()
    setError(null)
    if (password.length < 10) {
      setError('Use at least 10 characters.')
      return
    }
    if (password !== confirm) {
      setError('The two passwords do not match.')
      return
    }
    setBusy(true)
    try {
      await api.post('/api/v1/auth/password-reset', { token, password })
      setDone(true)
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : 'Could not reset the password. Try again.')
    } finally {
      setBusy(false)
    }
  }

  if (!token) {
    return (
      <div className="authlayout">
        <div className="authcard">
          <Brand asLink={false} />
          <h1>Reset link incomplete</h1>
          <p className="form-note">This page needs the token from the reset link. Generate a fresh link on the server.</p>
          <Link to="/forgot-password" className="btn-outline">How to reset</Link>
        </div>
      </div>
    )
  }

  if (done) {
    return (
      <div className="authlayout">
        <div className="authcard" role="status">
          <Brand asLink={false} />
          <h1>Password reset</h1>
          <p className="form-note">Every device has been signed out. Sign in with your new password.</p>
          <Link to="/signin" className="btn">Sign in</Link>
        </div>
      </div>
    )
  }

  return (
    <div className="authlayout">
      <form className="authcard" onSubmit={(event) => void submit(event)} aria-labelledby="reset-title">
        <Brand asLink={false} />
        <div>
          <h1 id="reset-title">Choose a new password</h1>
          <p className="form-note">This link can only be used once.</p>
        </div>
        <div className="field">
          <label htmlFor="reset-password">New password</label>
          <input
            id="reset-password"
            className="input"
            type="password"
            autoComplete="new-password"
            minLength={10}
            required
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
          <p className="hint">At least 10 characters.</p>
        </div>
        <div className="field">
          <label htmlFor="reset-confirm">Confirm new password</label>
          <input
            id="reset-confirm"
            className="input"
            type="password"
            autoComplete="new-password"
            minLength={10}
            required
            value={confirm}
            onChange={(event) => setConfirm(event.target.value)}
          />
        </div>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <button className="btn" type="submit" disabled={busy}>
          {busy ? 'Resetting…' : 'Reset password'}
        </button>
        <Link to="/forgot-password" className="quietlink">Need a new link?</Link>
      </form>
    </div>
  )
}
