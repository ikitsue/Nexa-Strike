import React, { useState, useEffect, useCallback } from 'react';
import { isActiveAdminProfile } from '../../../shared/adminAccess.mjs';
import { suggestionsAPI, mapsAPI, usersAPI, announcementsAPI, utilityPointsAPI } from '../api/supabaseApi';
import { useAuthStore } from '../store/authStore';
import { useNavigate } from 'react-router-dom';
import { useLanguage } from '../i18n';
import './Admin.css';

const PROFILE_SYNC_WARNINGS = {
  en: 'The ban succeeded, but local profile synchronization could not be confirmed.',
  fr: 'Le bannissement a réussi, mais la synchronisation locale du profil n’a pas pu être confirmée.',
  ru: 'Бан выполнен успешно, но локальную синхронизацию профиля подтвердить не удалось.',
  es: 'El bloqueo se realizó correctamente, pero no se pudo confirmar la sincronización local del perfil.',
  zh: '封禁已成功，但无法确认本地个人资料同步。',
};

const Admin = () => {
  const { t, language } = useLanguage();
  const [suggestions, setSuggestions] = useState([]);
  const [users, setUsers] = useState([]);
  const [maps, setMaps] = useState([]);
  const [announcements, setAnnouncements] = useState([]);
  const [automaticLines, setAutomaticLines] = useState([]);
  const [announcementForm, setAnnouncementForm] = useState({
    kind: 'information',
    title: '',
    message: '',
    active: true,
  });
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState('pending');
  const [activeTab, setActiveTab] = useState('suggestions'); // 'suggestions' or 'users'
  const [banReason, setBanReason] = useState('');
  const [selectedUserId, setSelectedUserId] = useState(null);
  const { user } = useAuthStore();
  const navigate = useNavigate();

  

  const fetchAnnouncements = useCallback(async () => {
    try {
      const [announcementResponse, mapResponse] = await Promise.all([
        announcementsAPI.getAll(),
        mapsAPI.getAll(),
      ]);
      setAnnouncements(announcementResponse.data || []);
      setMaps(mapResponse.data || []);
      const pointResponse = await utilityPointsAPI.getByMapIds(
        (mapResponse.data || []).map((map) => map.id),
      );
      setAutomaticLines((pointResponse.data || [])
        .filter((point) => point.utility_type === 'line')
        .sort((a, b) => new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime()));
    } catch (error) {
      console.error('Error fetching announcements:', error);
    } finally {
      setLoading(false);
    }
  }, []);

  const fetchMaps = useCallback(async () => {
    try {
      const response = await mapsAPI.getAll();
      setMaps(response.data);
    } catch (error) {
      console.error('Error fetching maps:', error);
    }
  }, []);

  const fetchSuggestions = useCallback(async () => {
    try {
      const response = await suggestionsAPI.getAll({ includeAuthorNames: true });
      setSuggestions(response.data);
    } catch (error) {
      console.error('Error fetching suggestions:', error);
    } finally {
      setLoading(false);
    }
  }, []);

  const fetchUsers = useCallback(async () => {
    try {
      setLoading(true);
      const response = await usersAPI.getAll();
      setUsers(response.data);
    } catch (error) {
      console.error('Error fetching users:', error);
      alert(t('errorFetchingUsers'));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    // Check if user is admin
    if (!isActiveAdminProfile(user)) {
      navigate('/');
      return;
    }

    if (activeTab === 'suggestions') {
      fetchSuggestions();
      fetchMaps();
    } else if (activeTab === 'users') {
      fetchUsers();
    } else if (activeTab === 'announcements') {
      fetchAnnouncements();
    }
  }, [user, navigate, activeTab, fetchSuggestions, fetchMaps, fetchUsers, fetchAnnouncements]);

  const handleUpdateStatus = async (id, status) => {
    try {
      await suggestionsAPI.update(id, { status });
      // Update local state
      setSuggestions(
        suggestions.map((s) =>
          s.id === id ? { ...s, status } : s
        )
      );
    } catch (error) {
      console.error('Error updating suggestion:', error);
      alert(t('suggestionUpdateFailed'));
    }
  };

  const handleBanUser = async (userId) => {
    const currentUserId = useAuthStore.getState().user?.id;
    if (!Number.isSafeInteger(currentUserId) || currentUserId <= 0 || currentUserId === userId) {
      return;
    }

    if (!banReason.trim()) {
      alert(t('enterBanReason'));
      return;
    }

    try {
      const response = await usersAPI.ban(userId, banReason);
      const profileSyncWarning =
        response.profileSync?.status === 'failed'
        || response.profileSync?.status === 'not_applied';
      if (profileSyncWarning) {
        console.error(
          'The user was banned, but the current profile was not synchronized:',
          response.profileSync,
        );
      }

      // Update local state
      setUsers(
        users.map((u) =>
          u.id === userId ? { ...u, banned: true, ban_reason: banReason } : u
        )
      );
      setBanReason('');
      setSelectedUserId(null);
      const confirmationMessages = [t('bannedSuccessfully')];
      if (profileSyncWarning) {
        confirmationMessages.push(PROFILE_SYNC_WARNINGS[language] || PROFILE_SYNC_WARNINGS.en);
      }
      alert(confirmationMessages.join('\n\n'));
    } catch (error) {
      console.error('Error banning user:', error);
      alert(t('banUserFailed'));
    }
  };

  const handleUnbanUser = async (userId) => {
    try {
      await usersAPI.unban(userId);
      // Update local state
      setUsers(
        users.map((u) =>
          u.id === userId ? { ...u, banned: false, ban_reason: null } : u
        )
      );
      alert(t('unbannedSuccessfully'));
    } catch (error) {
      console.error('Error unbanning user:', error);
      alert(t('unbanUserFailed'));
    }
  };

  const handlePublishAnnouncement = async (event) => {
    event.preventDefault();
    if (!announcementForm.title.trim() || !announcementForm.message.trim()) return;
    try {
      const response = await announcementsAPI.create({
        kind: announcementForm.kind,
        title: announcementForm.title.trim(),
        message: announcementForm.message.trim(),
        active: announcementForm.active,
      });
      setAnnouncements((current) => [response.data, ...current]);
      setAnnouncementForm({ kind: 'information', title: '', message: '', active: true });
      alert(t('announcementPublished'));
    } catch (error) {
      console.error('Error publishing announcement:', error);
      alert(t('announcementPublishFailed'));
    }
  };

  const handleDeleteAnnouncement = async (id) => {
    try {
      await announcementsAPI.delete(id);
      setAnnouncements((current) => current.filter((item) => item.id !== id));
      alert(t('announcementDeleted'));
    } catch (error) {
      console.error('Error deleting announcement:', error);
      alert(t('announcementDeleteFailed'));
    }
  };

  const handleDeleteAutomaticLine = async (line) => {
    if (!window.confirm(t('confirmDeletePoint'))) return;
    try {
      await utilityPointsAPI.delete(line.id);
      setAutomaticLines((current) => current.filter((item) => item.id !== line.id));
      alert(t('deletedSuccessfully'));
    } catch (error) {
      console.error('Error deleting automatic line activity:', error);
      alert(t('deletePointError'));
    }
  };

  const filteredSuggestions = suggestions.filter(
    (s) => filter === 'all' || s.status === filter
  );

  if (loading) return <div className="loading">{t('loading')}</div>;

  return (
    <div className="admin-panel">
      <h1>{t('adminPanel')}</h1>

      {/* Tab Navigation */}
      <div className="admin-tabs">
        <button
          className={`tab-btn ${activeTab === 'suggestions' ? 'active' : ''}`}
          onClick={() => setActiveTab('suggestions')}
        >
          📋 {t('suggestions')}
        </button>
        <button
          className={`tab-btn ${activeTab === 'users' ? 'active' : ''}`}
          onClick={() => setActiveTab('users')}
        >
          👥 {t('users')} ({users.length})
        </button>
        <button
          className={`tab-btn ${activeTab === 'announcements' ? 'active' : ''}`}
          onClick={() => setActiveTab('announcements')}
        >
          📰 {t('announcements')}
        </button>
      </div>

      {/* Suggestions Tab */}
      {activeTab === 'suggestions' && (
        <div className="suggestions-section">
          <h2>{t('suggestionManagement')}</h2>
          
          <div className="filter-buttons">
            <button
              className={`filter-btn ${filter === 'all' ? 'active' : ''}`}
              onClick={() => setFilter('all')}
            >
              {t('all')} ({suggestions.length})
            </button>
            <button
              className={`filter-btn ${filter === 'pending' ? 'active' : ''}`}
              onClick={() => setFilter('pending')}
            >
              {t('pending')} ({suggestions.filter((s) => s.status === 'pending').length})
            </button>
            <button
              className={`filter-btn ${filter === 'approved' ? 'active' : ''}`}
              onClick={() => setFilter('approved')}
            >
              {t('approved')} ({suggestions.filter((s) => s.status === 'approved').length})
            </button>
            <button
              className={`filter-btn ${filter === 'rejected' ? 'active' : ''}`}
              onClick={() => setFilter('rejected')}
            >
              {t('rejected')} ({suggestions.filter((s) => s.status === 'rejected').length})
            </button>
          </div>

          {filteredSuggestions.length === 0 ? (
            <div className="empty-state">
              <p>{filter !== 'all' ? t(filter) : t('noSuggestionsFound')}</p>
            </div>
          ) : (
            <div className="suggestions-table">
              {filteredSuggestions.map((suggestion) => (
                <div key={suggestion.id} className="suggestion-row">
                  <div className="suggestion-details">
                    <h3>{suggestion.title}</h3>
                    <p>{suggestion.description}</p>
                    <div className="suggestion-badges">
                      {suggestion.utility_type && (
                        <span className="badge">🎯 {suggestion.utility_type}</span>
                      )}
                      {suggestion.map_id && maps.length > 0 && (
                        <span className="badge">🗺️ {maps.find(m => m.id === suggestion.map_id)?.name || t('unknownMap')}</span>
                      )}
                    </div>
                    <div className="suggestion-info">
                      <span className="info-item">
                        <strong>{t('by')}:</strong> {suggestion.users?.username || t('unknown')}
                      </span>
                      <span className="info-item">
                        <strong>{t('date')}:</strong> {new Date(suggestion.created_at).toLocaleDateString(language)}
                      </span>
                      <span className={`status ${suggestion.status}`}>
                        {t(suggestion.status)}
                      </span>
                    </div>
                  </div>

                  <div className="suggestion-actions">
                    {suggestion.status !== 'approved' && (
                      <button
                        className="btn-approve"
                        onClick={() => handleUpdateStatus(suggestion.id, 'approved')}
                      >
                        ✓ {t('approve')}
                      </button>
                    )}
                    {suggestion.status !== 'rejected' && (
                      <button
                        className="btn-reject"
                        onClick={() => handleUpdateStatus(suggestion.id, 'rejected')}
                      >
                        ✗ {t('reject')}
                      </button>
                    )}
                    {suggestion.status !== 'pending' && (
                      <button
                        className="btn-pending"
                        onClick={() => handleUpdateStatus(suggestion.id, 'pending')}
                      >
                        ⟲ {t('pending')}
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Users Tab */}
      {activeTab === 'users' && (
        <div className="users-section">
          <h2>{t('userManagement')}</h2>
          
          {users.length === 0 ? (
            <div className="empty-state">
              <p>{t('noUsersFound')}</p>
            </div>
          ) : (
            <div className="users-table">
              <div className="users-header">
                <div className="user-col-name">{t('username')}</div>
                <div className="user-col-email">{t('email')}</div>
                <div className="user-col-role">{t('role')}</div>
                <div className="user-col-created">{t('created')}</div>
                <div className="user-col-status">{t('status')}</div>
                <div className="user-col-actions">{t('actions')}</div>
              </div>
              
              {users.map((u) => (
                <div key={u.id} className={`user-row ${u.banned ? 'banned' : ''}`}>
                  <div className="user-col-name">
                    <strong>{u.username}</strong>
                  </div>
                  <div className="user-col-email">{u.email}</div>
                  <div className="user-col-role">
                    <span className={`role-badge ${u.role}`}>{u.role}</span>
                  </div>
                  <div className="user-col-created">
                    {new Date(u.created_at).toLocaleDateString(language)}
                  </div>
                  <div className="user-col-status">
                    {u.banned ? (
                      <span className="status-banned">🚫 {t('banned')}</span>
                    ) : (
                      <span className="status-active">✓ {t('active')}</span>
                    )}
                  </div>
                  <div className="user-col-actions">
                    {u.banned ? (
                      <button
                        className="btn-unban"
                        onClick={() => handleUnbanUser(u.id)}
                      >
                        ↻ {t('unban')}
                      </button>
                    ) : u.id === user?.id ? null : (
                      <button
                        className="btn-ban"
                        onClick={() => setSelectedUserId(u.id)}
                      >
                        🚫 {t('ban')}
                      </button>
                    )}
                  </div>

                  {/* Ban Reason Input */}
                  {selectedUserId === u.id && !u.banned && u.id !== user?.id && (
                    <div className="ban-input-section">
                      <input
                        type="text"
                        placeholder={t('enterBanReason')}
                        value={banReason}
                        onChange={(e) => setBanReason(e.target.value)}
                        className="ban-reason-input"
                      />
                      <button
                        className="btn-confirm-ban"
                        onClick={() => handleBanUser(u.id)}
                      >
                        {t('confirmBan')}
                      </button>
                      <button
                        className="btn-cancel-ban"
                        onClick={() => setSelectedUserId(null)}
                      >
                        {t('cancel')}
                      </button>
                    </div>
                  )}
                  {/* Ban Reason Display */}
                  {u.banned && u.ban_reason && (
                    <div className="ban-reason-display">
                      <strong>{t('reason')}:</strong> {u.ban_reason}
                      <br />
                      <strong>{t('date')}:</strong> {new Date(u.banned_at).toLocaleString(language)}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {activeTab === 'announcements' && (
        <div className="announcements-admin-section">
          <h2>{t('announcements')}</h2>
          <form className="announcement-form" onSubmit={handlePublishAnnouncement}>
            <div className="announcement-form-row">
              <label>
                {t('announcementKind')}
                <select
                  value={announcementForm.kind}
                  onChange={(event) => setAnnouncementForm((current) => ({ ...current, kind: event.target.value }))}
                >
                  <option value="information">{t('information')}</option>
                  <option value="update">{t('update')}</option>
                  <option value="maintenance">{t('maintenance')}</option>
                </select>
              </label>
              <label>
                {t('announcementTitle')}
                <input
                  value={announcementForm.title}
                  onChange={(event) => setAnnouncementForm((current) => ({ ...current, title: event.target.value }))}
                  required
                />
              </label>
            </div>
            <label>
              {t('announcementMessage')}
              <textarea
                value={announcementForm.message}
                onChange={(event) => setAnnouncementForm((current) => ({ ...current, message: event.target.value }))}
                required
                rows={4}
              />
            </label>
            <button type="submit" className="btn-approve">{t('publishAnnouncement')}</button>
          </form>
          <div className="announcement-admin-list">
            {announcements.map((announcement) => (
              <article className="announcement-admin-card" key={announcement.id}>
                <div>
                  <span className="announcement-admin-kind">{t(announcement.kind)}</span>
                  <h3>{announcement.title}</h3>
                  <p>{announcement.message}</p>
                  <time>{new Date(announcement.created_at).toLocaleString(language)}</time>
                </div>
                <button type="button" className="btn-reject" onClick={() => handleDeleteAnnouncement(announcement.id)}>
                  {t('deleteAnnouncement')}
                </button>
              </article>
            ))}
          </div>
          <h2>{t('automaticLineActivity')}</h2>
          <div className="automatic-line-admin-list">
            {automaticLines.length === 0 ? (
              <p className="activity-empty">{t('noActivityFound')}</p>
            ) : automaticLines.map((line) => (
              <article className="automatic-line-admin-card" key={`${line.map_id}-${line.id}`}>
                <div>
                  <span className="automatic-line-admin-type">{t('newLineAdded')}</span>
                  <h3>{line.name || t('line')}</h3>
                  <p>{maps.find((map) => String(map.id) === String(line.map_id))?.name || t('unknownMap')}</p>
                  {line.created_at && (
                    <time>{new Date(line.created_at).toLocaleString(language)}</time>
                  )}
                </div>
                <button
                  type="button"
                  className="btn-reject"
                  onClick={() => handleDeleteAutomaticLine(line)}
                >
                  {t('deleteAutomaticLine')}
                </button>
              </article>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

export default Admin;
