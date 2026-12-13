import { useCallback, useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import { ApiError, apiRequest, uploadImage } from '../api';
import { playSound } from '../lib/sound';
import { showToast } from '../lib/toast';
import type {
  ParticleEffect,
  RedemptionItem,
  RewardItem,
  RewardRarity,
  WorkspaceDetail,
} from '../types';
import { Modal } from './Modal';
import { ParticleCanvas } from './ParticleCanvas';

interface RewardsPanelProps {
  workspace: WorkspaceDetail;
  refreshKey?: number;
  onWalletUpdated: () => Promise<void>;
}

const RARITY_LABELS: Record<RewardRarity, string> = {
  COMMON: 'Común',
  RARE: 'Raro',
  EPIC: 'Épico',
  LEGENDARY: 'Legendario',
  MYTHIC: 'Mítico',
};

const PARTICLE_LABELS: Record<ParticleEffect, string> = {
  NONE: 'Sin partículas',
  SPARKLES: 'Chispas doradas',
  CONFETTI: 'Confeti',
  GOLD_RAIN: 'Lluvia de GoldyCoins',
  FIREWORKS: 'Fuegos artificiales',
  AURA: 'Aura brillante',
};

export function RewardsPanel({ workspace, refreshKey = 0, onWalletUpdated }: RewardsPanelProps) {
  const [rewards, setRewards] = useState<RewardItem[]>([]);
  const [redemptions, setRedemptions] = useState<RedemptionItem[]>([]);
  const [rarityFilter, setRarityFilter] = useState<string>('');
  const [includeInactive, setIncludeInactive] = useState(false);

  const [showRewardModal, setShowRewardModal] = useState(false);
  const [editingRewardId, setEditingRewardId] = useState<string | null>(null);
  const [confirmDeleteReward, setConfirmDeleteReward] = useState<RewardItem | null>(null);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [costCoins, setCostCoins] = useState(50);
  const [stock, setStock] = useState('');
  const [groupId, setGroupId] = useState('');
  const [rarity, setRarity] = useState<RewardRarity>('COMMON');
  const [particleEffect, setParticleEffect] = useState<ParticleEffect>('CONFETTI');
  const [logoUrl, setLogoUrl] = useState('');
  const [bannerUrl, setBannerUrl] = useState('');
  const [uploadingField, setUploadingField] = useState<'logo' | 'banner' | null>(null);

  const [burstEffect, setBurstEffect] = useState<ParticleEffect>('NONE');
  const [burstKey, setBurstKey] = useState(0);

  const [error, setError] = useState<string | null>(null);

  const myMember = workspace.myMembership;
  const canCreate =
    workspace.type === 'COUPLE' || myMember?.role === 'INSTITUTION_ADMIN' || myMember?.role === 'TEACHER';

  const loadData = useCallback(async () => {
    try {
      const search = new URLSearchParams();
      if (rarityFilter) search.set('rarity', rarityFilter);
      if (includeInactive) search.set('includeInactive', 'true');
      const qs = search.toString() ? `?${search.toString()}` : '';
      const [rw, rd] = await Promise.all([
        apiRequest<RewardItem[]>(`/workspaces/${workspace.id}/rewards${qs}`),
        apiRequest<RedemptionItem[]>(`/workspaces/${workspace.id}/redemptions`),
      ]);
      setRewards(rw);
      setRedemptions(rd);
    } catch (err) {
      showToast('error', err instanceof ApiError ? err.message : 'Error cargando premios');
    }
  }, [workspace.id, rarityFilter, includeInactive]);

  useEffect(() => {
    void loadData();
  }, [loadData, refreshKey]);

  async function handleImageUpload(e: ChangeEvent<HTMLInputElement>, target: 'logo' | 'banner') {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    setUploadingField(target);
    try {
      const url = await uploadImage(file);
      if (target === 'logo') setLogoUrl(url);
      else setBannerUrl(url);
      showToast('info', 'Imagen subida correctamente.');
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'No se pudo subir la imagen';
      setError(msg);
      showToast('error', msg);
    } finally {
      setUploadingField(null);
    }
  }

  function openCreateModal() {
    setError(null);
    setEditingRewardId(null);
    setTitle('');
    setDescription('');
    setCostCoins(50);
    setStock('');
    setGroupId('');
    setRarity('COMMON');
    setParticleEffect('CONFETTI');
    setLogoUrl('');
    setBannerUrl('');
    setShowRewardModal(true);
  }

  function openEditModal(r: RewardItem) {
    setError(null);
    setEditingRewardId(r.id);
    setTitle(r.title);
    setDescription(r.description);
    setCostCoins(r.costCoins);
    setStock(r.stock === null ? '' : String(r.stock));
    setGroupId(r.groupId ?? '');
    setRarity(r.rarity);
    setParticleEffect(r.particleEffect);
    setLogoUrl(r.logoUrl ?? '');
    setBannerUrl(r.bannerUrl ?? '');
    setShowRewardModal(true);
  }

  async function handleSaveReward(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const payload = {
        title,
        description,
        costCoins,
        stock: stock.trim() ? Number(stock) : null,
        groupId: workspace.type === 'INSTITUTION' ? groupId || null : undefined,
        rarity,
        particleEffect,
        logoUrl: logoUrl.trim() || null,
        bannerUrl: bannerUrl.trim() || null,
      };

      if (editingRewardId) {
        await apiRequest(`/workspaces/${workspace.id}/rewards/${editingRewardId}`, {
          method: 'PATCH',
          body: payload,
        });
        showToast('success', 'Premio actualizado.');
      } else {
        await apiRequest(`/workspaces/${workspace.id}/rewards`, {
          method: 'POST',
          body: { ...payload, groupId: groupId || null },
        });
        showToast('success', 'Premio publicado.');
      }

      setShowRewardModal(false);
      setEditingRewardId(null);
      await loadData();
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'No se pudo guardar el premio';
      setError(msg);
      showToast('error', msg);
    }
  }

  async function handleToggleRewardActive(r: RewardItem) {
    try {
      await apiRequest(`/workspaces/${workspace.id}/rewards/${r.id}`, {
        method: 'PATCH',
        body: { isActive: !r.isActive },
      });
      showToast('info', r.isActive ? 'Premio pausado.' : 'Premio activado.');
      await loadData();
    } catch (err) {
      showToast('error', err instanceof ApiError ? err.message : 'No se pudo actualizar el estado del premio');
    }
  }

  async function handleDeleteReward() {
    if (!confirmDeleteReward) return;
    try {
      await apiRequest(`/workspaces/${workspace.id}/rewards/${confirmDeleteReward.id}`, {
        method: 'DELETE',
      });
      setConfirmDeleteReward(null);
      showToast('success', 'Premio eliminado.');
      await loadData();
    } catch (err) {
      setConfirmDeleteReward(null);
      showToast('error', err instanceof ApiError ? err.message : 'No se pudo eliminar el premio');
    }
  }

  async function handleRedeem(reward: RewardItem) {
    try {
      await apiRequest(`/workspaces/${workspace.id}/rewards/${reward.id}/redeem`, {
        method: 'POST',
        body: {},
      });
      if (reward.particleEffect !== 'NONE') {
        setBurstEffect(reward.particleEffect);
        setBurstKey((k) => k + 1);
      } else {
        setBurstEffect('SPARKLES');
        setBurstKey((k) => k + 1);
      }
      playSound('new_reward');
      showToast('success', `Canjeaste "${reward.title}" por ${reward.costCoins} GoldyCoins.`);
      await loadData();
      await onWalletUpdated();
    } catch (err) {
      showToast('error', err instanceof ApiError ? err.message : 'No se pudo canjear el premio');
    }
  }

  async function handleRedemptionAction(red: RedemptionItem, status: 'DELIVERED' | 'CANCELLED') {
    try {
      await apiRequest(`/workspaces/${workspace.id}/redemptions/${red.id}`, {
        method: 'PATCH',
        body: { status },
      });
      showToast(
        status === 'DELIVERED' ? 'success' : 'info',
        status === 'DELIVERED'
          ? 'Premio marcado como entregado.'
          : 'Canje cancelado y GoldyCoins reembolsadas.',
      );
      await loadData();
      await onWalletUpdated();
    } catch (err) {
      showToast('error', err instanceof ApiError ? err.message : 'No se pudo actualizar el canje');
    }
  }

  return (
    <section>
      <ParticleCanvas effect={burstEffect} burstKey={burstKey} />

      <div className="between" style={{ marginBottom: '1rem' }}>
        <div>
          <h2 style={{ margin: 0 }}>Tienda de Premios y Recompensas</h2>
          <p className="muted" style={{ margin: 0 }}>
            Personaliza premios con rareza, logo, banner y efectos especiales al canjear.
          </p>
        </div>
        <div className="row">
          {canCreate ? (
            <label className="inline-check" style={{ margin: 0 }}>
              <input
                type="checkbox"
                checked={includeInactive}
                onChange={(e) => setIncludeInactive(e.target.checked)}
              />
              Ver pausados
            </label>
          ) : null}

          <select
            aria-label="Filtrar por rareza"
            value={rarityFilter}
            onChange={(e) => setRarityFilter(e.target.value)}
            style={{ width: 'auto', minWidth: '165px' }}
          >
            <option value="">Todas las rarezas</option>
            {Object.entries(RARITY_LABELS).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </select>

          {canCreate ? (
            <button type="button" className="primary" onClick={openCreateModal}>
              + Nuevo premio
            </button>
          ) : null}
        </div>
      </div>

      <div className="grid">
        {rewards.map((r) => {
          const isCreator = r.createdByMemberId === myMember?.id;
          const canManageReward =
            (workspace.type === 'COUPLE' && isCreator) ||
            (workspace.type === 'INSTITUTION' &&
              (myMember?.role === 'INSTITUTION_ADMIN' || myMember?.role === 'TEACHER'));
          const canRedeem =
            r.isActive &&
            ((workspace.type === 'COUPLE' && !isCreator) ||
              (workspace.type === 'INSTITUTION' && myMember?.role === 'STUDENT'));
          const outOfStock = r.stock !== null && r.stock <= 0;

          return (
            <article
              key={r.id}
              className={`card reward-card rarity-${r.rarity} effect-${r.particleEffect}`}
              style={{ opacity: r.isActive ? 1 : 0.72 }}
            >
              {r.particleEffect !== 'NONE' ? (
                <div className="reward-particles" aria-hidden="true">
                  {Array.from({ length: 12 }).map((_, i) => (
                    <span key={i} className="rp" />
                  ))}
                </div>
              ) : null}

              {r.bannerUrl ? (
                <div className="reward-banner">
                  <img src={r.bannerUrl} alt={`Banner de ${r.title}`} />
                </div>
              ) : null}

              <div className="card-header">
                <div className="row" style={{ alignItems: 'flex-start' }}>
                  {r.logoUrl ? (
                    <img src={r.logoUrl} alt={`Logo de ${r.title}`} className="reward-logo" />
                  ) : null}
                  <div>
                    <div className="row" style={{ gap: '0.35rem', marginBottom: '0.25rem' }}>
                      <span className={`badge rarity-badge-${r.rarity}`}>{RARITY_LABELS[r.rarity]}</span>
                      {!r.isActive ? <span className="badge rejected">Pausado</span> : null}
                      {r.groupName ? <span className="badge">{r.groupName}</span> : null}
                    </div>
                    <h3>{r.title}</h3>
                  </div>
                </div>
                <span className="coin-pill">🪙 {r.costCoins}</span>
              </div>

              <p className="muted">{r.description || 'Sin descripción.'}</p>
              <p className="muted" style={{ fontSize: '0.82rem' }}>
                Por: <strong>{r.creatorName}</strong> · Stock: {r.stock === null ? 'Ilimitado' : r.stock}
                {r.particleEffect !== 'NONE' ? ` · ✨ ${PARTICLE_LABELS[r.particleEffect]}` : ''}
              </p>

              <div className="row">
                {canRedeem ? (
                  <button
                    type="button"
                    className="primary"
                    disabled={outOfStock}
                    onClick={() => void handleRedeem(r)}
                  >
                    {outOfStock ? 'Sin stock' : `Canjear por ${r.costCoins} 🪙`}
                  </button>
                ) : null}

                {canManageReward ? (
                  <>
                    <button type="button" className="secondary" onClick={() => openEditModal(r)}>
                      Editar
                    </button>
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => void handleToggleRewardActive(r)}
                    >
                      {r.isActive ? 'Pausar' : 'Activar'}
                    </button>
                    <button
                      type="button"
                      className="danger"
                      onClick={() => setConfirmDeleteReward(r)}
                    >
                      Eliminar
                    </button>
                  </>
                ) : null}
              </div>
            </article>
          );
        })}
      </div>

      {rewards.length === 0 ? (
        <div className="card">
          <p className="muted" style={{ margin: 0 }}>
            No hay premios publicados todavía.
          </p>
        </div>
      ) : null}

      <div className="card" style={{ marginTop: '1.25rem' }}>
        <h3 style={{ marginBottom: '0.75rem' }}>Canjes ({redemptions.length})</h3>
        {redemptions.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>
            Sin canjes registrados todavía.
          </p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Premio</th>
                  <th>Solicitante</th>
                  <th>Costo</th>
                  <th>Estado</th>
                  <th>Acciones</th>
                </tr>
              </thead>
              <tbody>
                {redemptions.map((red) => (
                  <tr key={red.id}>
                    <td>{red.rewardTitle}</td>
                    <td>{red.redeemerName}</td>
                    <td>🪙 {red.costCoinsSnapshot}</td>
                    <td>
                      <span
                        className={`badge ${
                          red.status === 'DELIVERED'
                            ? 'active'
                            : red.status === 'CANCELLED'
                              ? 'rejected'
                              : 'pending'
                        }`}
                      >
                        {red.status}
                      </span>
                    </td>
                    <td>
                      {red.canManage ? (
                        <div className="row">
                          <button
                            type="button"
                            className="success"
                            onClick={() => void handleRedemptionAction(red, 'DELIVERED')}
                          >
                            Entregar
                          </button>
                          <button
                            type="button"
                            className="danger"
                            onClick={() => void handleRedemptionAction(red, 'CANCELLED')}
                          >
                            Cancelar y reembolsar
                          </button>
                        </div>
                      ) : (
                        '—'
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <Modal
        open={showRewardModal}
        title={editingRewardId ? 'Editar premio' : 'Crear premio enriquecido'}
        onClose={() => {
          setShowRewardModal(false);
          setEditingRewardId(null);
        }}
      >
        <form onSubmit={handleSaveReward}>
          {error ? <div className="alert error">{error}</div> : null}
          {workspace.type === 'INSTITUTION' ? (
            <div className="field">
              <label htmlFor="rew-group">Curso / Taller (opcional)</label>
              <select id="rew-group" value={groupId} onChange={(e) => setGroupId(e.target.value)}>
                <option value="">General de la institución</option>
                {workspace.groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </select>
            </div>
          ) : null}

          <div className="field">
            <label htmlFor="rew-title">Nombre del premio</label>
            <input
              id="rew-title"
              required
              minLength={2}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </div>

          <div className="field">
            <label htmlFor="rew-desc">Descripción</label>
            <textarea
              id="rew-desc"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>

          <div className="row">
            <div className="field" style={{ flex: '1 1 150px' }}>
              <label htmlFor="rew-cost">Costo (GoldyCoins)</label>
              <input
                id="rew-cost"
                type="number"
                min={1}
                required
                value={costCoins}
                onChange={(e) => setCostCoins(Number(e.target.value))}
              />
            </div>

            <div className="field" style={{ flex: '1 1 150px' }}>
              <label htmlFor="rew-stock">Stock (vacío = ilimitado)</label>
              <input
                id="rew-stock"
                type="number"
                min={0}
                value={stock}
                onChange={(e) => setStock(e.target.value)}
              />
            </div>
          </div>

          <div className="row">
            <div className="field" style={{ flex: '1 1 180px' }}>
              <label htmlFor="rew-rarity">Rareza del premio</label>
              <select
                id="rew-rarity"
                value={rarity}
                onChange={(e) => setRarity(e.target.value as RewardRarity)}
              >
                {Object.entries(RARITY_LABELS).map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </select>
            </div>

            <div className="field" style={{ flex: '1 1 180px' }}>
              <label htmlFor="rew-particle">Efecto de partículas</label>
              <select
                id="rew-particle"
                value={particleEffect}
                onChange={(e) => setParticleEffect(e.target.value as ParticleEffect)}
              >
                {Object.entries(PARTICLE_LABELS).map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="quiz-box">
            <div className="field">
              <label htmlFor="rew-logo-file">Logo del premio (subir imagen opcional)</label>
              <input
                id="rew-logo-file"
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                disabled={uploadingField === 'logo'}
                onChange={(e) => void handleImageUpload(e, 'logo')}
              />
            </div>
            <div className="field" style={{ marginBottom: 0 }}>
              <label htmlFor="rew-logo-url">O URL del logo</label>
              <input
                id="rew-logo-url"
                placeholder="https://... o /api/v1/uploads/..."
                value={logoUrl}
                onChange={(e) => setLogoUrl(e.target.value)}
              />
            </div>
          </div>

          <div className="quiz-box">
            <div className="field">
              <label htmlFor="rew-banner-file">Banner del premio (subir imagen opcional)</label>
              <input
                id="rew-banner-file"
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                disabled={uploadingField === 'banner'}
                onChange={(e) => void handleImageUpload(e, 'banner')}
              />
            </div>
            <div className="field" style={{ marginBottom: 0 }}>
              <label htmlFor="rew-banner-url">O URL del banner</label>
              <input
                id="rew-banner-url"
                placeholder="https://... o /api/v1/uploads/..."
                value={bannerUrl}
                onChange={(e) => setBannerUrl(e.target.value)}
              />
            </div>
          </div>

          <button type="submit" className="primary" style={{ width: '100%' }}>
            {editingRewardId ? 'Guardar cambios' : 'Publicar premio'}
          </button>
        </form>
      </Modal>

      <Modal
        open={confirmDeleteReward !== null}
        title="¿Eliminar premio?"
        onClose={() => setConfirmDeleteReward(null)}
      >
        {confirmDeleteReward ? (
          <div>
            <p>
              Vas a eliminar <strong>{confirmDeleteReward.title}</strong>. Si tiene canjes pendientes de entrega,
              deberás resolverlos primero o pausar el premio.
            </p>
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="secondary"
                autoFocus
                onClick={() => setConfirmDeleteReward(null)}
              >
                Cancelar
              </button>
              <button
                type="button"
                className="danger"
                onClick={() => void handleDeleteReward()}
              >
                Sí, eliminar
              </button>
            </div>
          </div>
        ) : null}
      </Modal>
    </section>
  );
}
