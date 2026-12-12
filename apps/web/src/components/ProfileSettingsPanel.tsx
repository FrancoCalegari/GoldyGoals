import { useState, type ChangeEvent, type FormEvent } from 'react';
import { ApiError, apiRequest, uploadImage } from '../api';
import { playSound, setGlobalSoundEnabled } from '../lib/sound';
import type { AuthUser, WorkspaceDetail } from '../types';

interface ProfileSettingsPanelProps {
  user: AuthUser;
  workspace: WorkspaceDetail | null;
  onProfileUpdated: (user: AuthUser) => void;
}

export function ProfileSettingsPanel({ user, workspace, onProfileUpdated }: ProfileSettingsPanelProps) {
  const [name, setName] = useState(user.name);
  const [avatarUrl, setAvatarUrl] = useState(user.avatarUrl ?? '');
  const [instagram, setInstagram] = useState(user.contactLinks?.instagram ?? '');
  const [facebook, setFacebook] = useState(user.contactLinks?.facebook ?? '');
  const [website, setWebsite] = useState(user.contactLinks?.website ?? '');
  const [whatsapp, setWhatsapp] = useState(user.contactLinks?.whatsapp ?? '');
  const [soundEnabled, setSoundEnabled] = useState(user.soundEnabled ?? true);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');

  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function handleAvatarUpload(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    setUploading(true);
    try {
      const url = await uploadImage(file);
      setAvatarUrl(url);
      setNotice('Imagen subida. Guarda los cambios para aplicarla en tu perfil.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Error subiendo imagen');
    } finally {
      setUploading(false);
    }
  }

  async function handleSaveProfile(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      const updated = await apiRequest<AuthUser>('/users/me/profile', {
        method: 'PATCH',
        body: {
          name,
          avatarUrl: avatarUrl.trim() || null,
          contactLinks: {
            instagram,
            facebook,
            website,
            whatsapp,
          },
          soundEnabled,
        },
      });
      setGlobalSoundEnabled(Boolean(updated.soundEnabled));
      onProfileUpdated(updated);
      setNotice('Perfil y preferencias actualizados.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo actualizar el perfil');
    }
  }

  async function handlePasswordChange(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await apiRequest('/users/me/password', {
        method: 'POST',
        body: { currentPassword, newPassword },
      });
      setCurrentPassword('');
      setNewPassword('');
      setNotice('Contraseña actualizada correctamente.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo cambiar la contraseña');
    }
  }

  return (
    <section>
      {error ? <div className="alert error">{error}</div> : null}
      {notice ? <div className="alert success">{notice}</div> : null}

      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))' }}>
        <div className="card">
          <h2 style={{ marginBottom: '0.85rem' }}>Perfil y Preferencias</h2>
          <form onSubmit={handleSaveProfile}>
            <div className="row" style={{ marginBottom: '1rem' }}>
              <div className="avatar-lg">
                {avatarUrl ? (
                  <img src={avatarUrl} alt={`Avatar de ${name}`} />
                ) : (
                  <span>{name.slice(0, 2).toUpperCase()}</span>
                )}
              </div>
              <div style={{ flex: '1 1 200px' }}>
                <label htmlFor="prof-avatar-file" style={{ fontWeight: 600, display: 'block', marginBottom: '0.25rem' }}>
                  Subir foto de perfil
                </label>
                <input
                  id="prof-avatar-file"
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  onChange={(e) => void handleAvatarUpload(e)}
                  disabled={uploading}
                />
              </div>
            </div>

            <div className="field">
              <label htmlFor="prof-avatar-url">O URL de foto de perfil (opcional)</label>
              <input
                id="prof-avatar-url"
                type="text"
                placeholder="https://... o /api/v1/uploads/..."
                value={avatarUrl}
                onChange={(e) => setAvatarUrl(e.target.value)}
              />
            </div>

            <div className="field">
              <label htmlFor="prof-name">Nombre visible</label>
              <input
                id="prof-name"
                required
                minLength={2}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>

            <fieldset style={{ border: '1px solid var(--border)', borderRadius: '12px', padding: '0.85rem', marginBottom: '1rem' }}>
              <legend style={{ fontWeight: 700, padding: '0 0.4rem' }}>Métodos de contacto (opcionales)</legend>

              <div className="field">
                <label htmlFor="prof-ig">Instagram</label>
                <input
                  id="prof-ig"
                  placeholder="@usuario o https://instagram.com/..."
                  value={instagram}
                  onChange={(e) => setInstagram(e.target.value)}
                />
              </div>

              <div className="field">
                <label htmlFor="prof-fb">Facebook</label>
                <input
                  id="prof-fb"
                  placeholder="https://facebook.com/..."
                  value={facebook}
                  onChange={(e) => setFacebook(e.target.value)}
                />
              </div>

              <div className="field">
                <label htmlFor="prof-web">Web personal</label>
                <input
                  id="prof-web"
                  type="url"
                  placeholder="https://tusitio.com"
                  value={website}
                  onChange={(e) => setWebsite(e.target.value)}
                />
              </div>

              <div className="field" style={{ marginBottom: 0 }}>
                <label htmlFor="prof-wa">WhatsApp</label>
                <input
                  id="prof-wa"
                  placeholder="+54 9 11 ... o enlace wa.me"
                  value={whatsapp}
                  onChange={(e) => setWhatsapp(e.target.value)}
                />
              </div>
            </fieldset>

            <div className="between" style={{ marginBottom: '1rem' }}>
              <label className="inline-check">
                <input
                  type="checkbox"
                  checked={soundEnabled}
                  onChange={(e) => setSoundEnabled(e.target.checked)}
                />
                Activar sonidos de notificaciones y Time Quest
              </label>
              <button
                type="button"
                className="secondary"
                onClick={() => playSound('coin_received', true)}
              >
                Probar sonido
              </button>
            </div>

            <button type="submit" className="primary" style={{ width: '100%' }}>
              Guardar perfil
            </button>
          </form>
        </div>

        <div className="card">
          <h2 style={{ marginBottom: '0.85rem' }}>Seguridad — Cambio de contraseña</h2>
          <form onSubmit={handlePasswordChange}>
            <div className="field">
              <label htmlFor="pass-current">Contraseña actual</label>
              <input
                id="pass-current"
                type="password"
                autoComplete="current-password"
                required
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
              />
            </div>

            <div className="field">
              <label htmlFor="pass-new">Nueva contraseña (mínimo 6 caracteres)</label>
              <input
                id="pass-new"
                type="password"
                autoComplete="new-password"
                required
                minLength={6}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
              />
            </div>

            <button type="submit" className="secondary" style={{ width: '100%' }}>
              Actualizar contraseña
            </button>
          </form>

          {workspace && workspace.members.length > 0 ? (
            <div style={{ marginTop: '1.5rem' }}>
              <h3 style={{ marginBottom: '0.6rem' }}>Miembros del espacio ({workspace.members.length})</h3>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
                {workspace.members.map((m) => (
                  <div key={m.id} className="quiz-box" style={{ marginBottom: 0 }}>
                    <div className="row">
                      <div className="avatar-sm">
                        {m.avatarUrl ? (
                          <img src={m.avatarUrl} alt={m.name} />
                        ) : (
                          <span>{m.name.slice(0, 2).toUpperCase()}</span>
                        )}
                      </div>
                      <div>
                        <strong>{m.name}</strong> <span className="badge">{m.role}</span>
                        <div className="muted" style={{ fontSize: '0.82rem' }}>{m.email}</div>
                      </div>
                    </div>
                    {m.contactLinks && Object.keys(m.contactLinks).length > 0 ? (
                      <div className="row" style={{ marginTop: '0.5rem', fontSize: '0.82rem' }}>
                        {m.contactLinks.instagram ? <span className="badge info">IG: {m.contactLinks.instagram}</span> : null}
                        {m.contactLinks.facebook ? <span className="badge info">FB: {m.contactLinks.facebook}</span> : null}
                        {m.contactLinks.whatsapp ? <span className="badge active">WA: {m.contactLinks.whatsapp}</span> : null}
                        {m.contactLinks.website ? (
                          <a href={m.contactLinks.website} target="_blank" rel="noreferrer" className="badge">
                            Web
                          </a>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </section>
  );
}
