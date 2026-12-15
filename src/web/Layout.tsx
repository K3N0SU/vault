import { useEffect, useState, type ReactNode } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import { useAuth } from './auth';
import { advisorClient } from './api';
import { useApi, applyTheme, initialTheme, type Theme } from './hooks';
import { SyntheticBadge } from './ui';
import {
  IconBank, IconChart, IconFlow, IconHome, IconLedger, IconLogout, IconMoon, IconReceipt, IconRisk, IconScale,
  IconShield, IconSun, IconTarget, IconUpload, IconUsers, IconWallet, IconLink, Logo,
} from './icons';

interface NavItem { to: string; label: string; icon: ReactNode; roles?: string[] }

const NAV: { section: string; items: NavItem[] }[] = [
  {
    section: 'Overview',
    items: [
      { to: '/', label: 'Dashboard', icon: <IconHome /> },
      { to: '/accounts', label: 'Accounts', icon: <IconBank /> },
      { to: '/cashflow', label: 'Cash flow', icon: <IconFlow /> },
      { to: '/budgets', label: 'Budgets', icon: <IconWallet /> },
    ],
  },
  {
    section: 'Investing',
    items: [
      { to: '/investments', label: 'Performance', icon: <IconChart /> },
      { to: '/risk', label: 'Risk', icon: <IconRisk /> },
      { to: '/tax-lots', label: 'Tax lots', icon: <IconReceipt /> },
      { to: '/rebalance', label: 'Rebalance', icon: <IconScale /> },
      { to: '/planner', label: 'Retirement plan', icon: <IconTarget /> },
    ],
  },
  {
    section: 'Data',
    items: [
      { to: '/import', label: 'Import', icon: <IconUpload />, roles: ['owner'] },
      { to: '/connections', label: 'Connections', icon: <IconLink />, roles: ['owner'] },
      { to: '/ledger', label: 'Ledger', icon: <IconLedger /> },
    ],
  },
  {
    section: 'Settings',
    items: [
      { to: '/security', label: 'Security', icon: <IconShield /> },
      { to: '/admin', label: 'Admin', icon: <IconUsers />, roles: ['admin'] },
    ],
  },
];

function ClientPicker() {
  const { data } = useApi<{ id: string; displayName: string }[]>('/clients');
  const [value, setValue] = useState(advisorClient.get() ?? '');
  useEffect(() => {
    if (data && data.length && !data.some((c) => c.id === value)) {
      advisorClient.set(data[0].id);
      setValue(data[0].id);
      window.location.reload();
    }
  }, [data, value]);
  if (!data) return null;
  return (
    <select
      className="input"
      style={{ width: 220, height: 34 }}
      aria-label="Client"
      value={value}
      onChange={(e) => {
        advisorClient.set(e.target.value);
        setValue(e.target.value);
        window.location.reload();
      }}
    >
      {data.map((c) => (
        <option key={c.id} value={c.id}>{c.displayName}</option>
      ))}
    </select>
  );
}

export function Layout({ children }: { children: ReactNode }) {
  const { user, logout } = useAuth();
  const nav = useNavigate();
  const [theme, setTheme] = useState<Theme>(initialTheme());
  const role = user!.role;
  const sections = NAV.map((s) => ({
    ...s,
    items: s.items.filter((i) => {
      if (role === 'admin') return i.to === '/admin' || i.to === '/security';
      return !i.roles || i.roles.includes(role);
    }),
  })).filter((s) => s.items.length);

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          <Logo /> Vault
        </div>
        <nav className="nav">
          {sections.map((s) => (
            <div key={s.section}>
              <div className="nav-section">{s.section}</div>
              {s.items.map((i) => (
                <NavLink key={i.to} to={i.to} end={i.to === '/'}>
                  {i.icon}
                  {i.label}
                </NavLink>
              ))}
            </div>
          ))}
        </nav>
        <div className="sidebar-foot">Portfolio project. Demo data is synthetic.</div>
      </aside>
      <div className="main">
        <header className="topbar">
          <div className="row">
            {role === 'advisor' && (
              <>
                <span className="badge">Advisor · read only</span>
                <ClientPicker />
              </>
            )}
            {role === 'admin' && <span className="badge">Administrator</span>}
            <SyntheticBadge />
          </div>
          <div className="topbar-right">
            <button
              className="icon-btn"
              aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              onClick={() => {
                const t = theme === 'dark' ? 'light' : 'dark';
                applyTheme(t);
                setTheme(t);
              }}
            >
              {theme === 'dark' ? <IconSun /> : <IconMoon />}
            </button>
            <div style={{ textAlign: 'right', lineHeight: 1.2 }}>
              <div style={{ fontWeight: 600 }}>{user!.displayName}</div>
              <div className="small muted">{user!.email}</div>
            </div>
            <button
              className="icon-btn"
              aria-label="Sign out"
              onClick={async () => {
                await logout();
                nav('/login');
              }}
            >
              <IconLogout />
            </button>
          </div>
        </header>
        <main className="content">{children}</main>
      </div>
    </div>
  );
}
