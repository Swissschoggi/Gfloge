import { useEffect } from 'react'
import { Link } from 'react-router'
import { IconChevron, IconDownload, IconRisk, IconSettings, IconStats, IconTrips, IconUpload } from '../components/icons'
import { useInstallPrompt } from '../lib/pwa'

// The mobile overflow menu: everything that doesn't fit the tab bar.
const ITEMS = [
  { to: '/trips', label: 'Trips', icon: IconTrips },
  { to: '/stats', label: 'Stats', icon: IconStats },
  { to: '/travel-risk', label: 'Travel risk', icon: IconRisk },
  { to: '/import', label: 'Import flights', icon: IconUpload },
  { to: '/settings', label: 'Settings', icon: IconSettings },
] as const

export function MorePage() {
  const pwa = useInstallPrompt()
  useEffect(() => {
    document.title = 'More · Gfloge'
  }, [])
  return (
    <article className="page">
      <h1>More</h1>
      <nav aria-label="More destinations">
        <ul className="menu">
          {ITEMS.map(({ to, label, icon: Icon }) => (
            <li key={to}>
              <Link to={to} className="menuitem">
                <Icon />
                <span>{label}</span>
                <IconChevron className="menuitem__chevron" />
              </Link>
            </li>
          ))}
        </ul>
      </nav>

      {!pwa.installed && (
        <section className="data-panel">
          <h2 className="data-panel__title">Install Gfloge</h2>
          <p className="form-note" style={{ marginBottom: 'var(--space-s)' }}>
            Keep Gfloge on your home screen. It opens full-screen and still starts when the signal drops.
          </p>
          {pwa.canInstall ? (
            <button type="button" className="btn" onClick={() => void pwa.install()}>
              <IconDownload size={18} /> Install app
            </button>
          ) : pwa.ios ? (
            <p className="form-note">On iPhone or iPad: tap Share, then “Add to Home Screen”.</p>
          ) : (
            <p className="form-note">Use your browser menu → “Install app” when it is available.</p>
          )}
        </section>
      )}
    </article>
  )
}
