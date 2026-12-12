import { useEffect } from 'react'
import { Link } from 'react-router'
import { Brand } from '../components/Brand'

export function ForgotPasswordPage() {
  useEffect(() => {
    document.title = 'Reset password · Gfloge'
  }, [])

  return (
    <div className="authlayout">
      <div className="authcard">
        <Brand asLink={false} />
        <div>
          <h1>Reset your password</h1>
          <p className="form-note">
            Gfloge is self-hosted and does not send email. Whoever runs your server can create a single-use
            reset link for you.
          </p>
        </div>

        <div className="field">
          <span>On the server (Docker)</span>
          <pre className="cmdblock"><code>docker compose exec app npm run reset-password -- you@example.com</code></pre>
        </div>
        <div className="field">
          <span>Or from a local checkout</span>
          <pre className="cmdblock"><code>npm run reset-password -- you@example.com</code></pre>
        </div>

        <p className="form-note">
          The command prints a link that works once and expires after 30 minutes. Opening it lets you choose a
          new password; every signed-in session is revoked afterwards.
        </p>
        <p className="form-note">
          The link uses the Public URL from Settings → Instance (or <code>GF_PUBLIC_URL</code>), so set that once
          and it will open on your real domain instead of localhost.
        </p>
        <p className="form-note">
          Already signed in on another device? Change your password under Settings → Profile.
        </p>

        <Link to="/signin" className="btn-outline">Back to sign in</Link>
      </div>
    </div>
  )
}
