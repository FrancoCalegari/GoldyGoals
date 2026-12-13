import { useState } from 'react';
import { apiRequest } from '../api';
import type { NotificationItem } from '../types';
import { Modal } from './Modal';

interface NotificationBellProps {
  items: NotificationItem[];
  unreadCount: number;
  onRefresh: () => Promise<void>;
}

export function NotificationBell({ items, unreadCount, onRefresh }: NotificationBellProps) {
  const [open, setOpen] = useState(false);

  async function markRead(id: string) {
    await apiRequest(`/notifications/${id}/read`, { method: 'PATCH' }).catch(() => {});
    await onRefresh();
  }

  async function markAllRead() {
    await apiRequest('/notifications/read-all', { method: 'POST', body: {} }).catch(() => {});
    await onRefresh();
  }

  return (
    <>
      <button
        type="button"
        className="secondary"
        aria-label={`Notificaciones (${unreadCount} sin leer)`}
        onClick={() => setOpen(true)}
      >
        🔔 {unreadCount > 0 ? <span className="badge pending">{unreadCount}</span> : '0'}
      </button>

      <Modal open={open} title="Notificaciones" onClose={() => setOpen(false)}>
        <div className="between" style={{ marginBottom: '0.85rem' }}>
          <span className="muted">{unreadCount} sin leer</span>
          {unreadCount > 0 ? (
            <button type="button" className="secondary" onClick={() => void markAllRead()}>
              Marcar todas como leídas
            </button>
          ) : null}
        </div>

        {items.length === 0 ? (
          <p className="muted">No tienes notificaciones todavía.</p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
            {items.map((n) => (
              <div
                key={n.id}
                className="quiz-box"
                style={{
                  marginBottom: 0,
                  borderColor: n.isRead ? 'var(--md-outline-variant)' : 'var(--md-secondary)',
                  background: n.isRead ? 'var(--md-surface-container-lowest)' : 'var(--md-secondary-container)',
                  color: n.isRead ? 'var(--md-on-surface)' : 'var(--md-on-secondary-container)',
                }}
              >
                <div className="between">
                  <strong>{n.title}</strong>
                  {!n.isRead ? (
                    <button
                      type="button"
                      className="secondary"
                      style={{ minHeight: '30px', padding: '0.15rem 0.55rem', fontSize: '0.78rem' }}
                      onClick={() => void markRead(n.id)}
                    >
                      Leída
                    </button>
                  ) : (
                    <span className="muted" style={{ fontSize: '0.75rem' }}>Leída</span>
                  )}
                </div>
                <p style={{ margin: '0.25rem 0 0' }}>{n.body}</p>
              </div>
            ))}
          </div>
        )}
      </Modal>
    </>
  );
}
