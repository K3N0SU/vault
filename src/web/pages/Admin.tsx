import { api } from '../api';
import { useApi } from '../hooks';
import { dateTime } from '../format';
import { Card, Loading, PageHead } from '../ui';

interface U { id: string; email: string; displayName: string; role: string; totpEnabled: boolean; locked: boolean; createdAt: number }
interface A { id: number; userId: string | null; event: string; ip: string | null; createdAt: number; detail: Record<string, unknown> | null }

export default function Admin() {
  const users = useApi<U[]>('/admin/users');
  const audit = useApi<A[]>('/admin/audit');
  async function unlock(id: string) {
    await api(`/admin/users/${id}/unlock`, { method: 'POST' });
    users.reload();
    audit.reload();
  }
  const emailOf = (id: string | null) => users.data?.find((u) => u.id === id)?.email ?? (id ? id.slice(0, 8) : 'anonymous');
  return (
    <>
      <PageHead title="Administration" subtitle="Admins manage accounts and review security events. They cannot see anyone's financial data." />
      <Card title="Users" flush>
        {!users.data ? <Loading /> : (
          <table className="table">
            <thead><tr><th>User</th><th>Role</th><th>Two-step</th><th>Created</th><th /></tr></thead>
            <tbody>
              {users.data.map((u) => (
                <tr key={u.id}>
                  <td><div className="cell-main">{u.displayName}</div><div className="cell-sub">{u.email}</div></td>
                  <td><span className="tag">{u.role}</span></td>
                  <td>{u.totpEnabled ? <span className="badge ok">On</span> : <span className="muted small">Off</span>}</td>
                  <td className="small muted">{dateTime(u.createdAt)}</td>
                  <td className="r">{u.locked ? <button className="btn sm" onClick={() => unlock(u.id)}>Unlock</button> : null}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      <Card title="Security events" subtitle="Most recent first" className="mt-16" flush>
        {!audit.data ? <Loading /> : (
          <div className="table-wrap" style={{ maxHeight: 560, overflow: 'auto' }}>
            <table className="table">
              <thead><tr><th>When</th><th>Event</th><th>User</th><th>IP</th><th>Detail</th></tr></thead>
              <tbody>
                {audit.data.map((a) => (
                  <tr key={a.id}>
                    <td className="small muted" style={{ whiteSpace: 'nowrap' }}>{dateTime(a.createdAt)}</td>
                    <td className="mono">{a.event}</td>
                    <td className="small">{emailOf(a.userId)}</td>
                    <td className="small muted mono">{a.ip ?? ''}</td>
                    <td className="small muted mono">{a.detail ? JSON.stringify(a.detail) : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}
