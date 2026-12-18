import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { announcementsAPI, mapsAPI, utilityPointsAPI } from '../api/supabaseApi';
import { useLanguage } from '../i18n';
import './Activity.css';

const Activity = () => {
  const { t, language } = useLanguage();
  const [announcements, setAnnouncements] = useState([]);
  const [lines, setLines] = useState([]);
  const [mapsById, setMapsById] = useState(new Map());
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const loadActivity = async () => {
      try {
        const [announcementResponse, mapResponse] = await Promise.all([
          announcementsAPI.getAll(),
          mapsAPI.getAll(),
        ]);
        const maps = mapResponse.data || [];
        setMapsById(new Map(maps.map((map) => [String(map.id), map])));
        setAnnouncements((announcementResponse.data || []).filter((item) => item.active));

        const pointResponse = await utilityPointsAPI.getByMapIds(maps.map((map) => map.id));
        const linePoints = (pointResponse.data || [])
          .filter((point) => ['line', 'line_group'].includes(point.utility_type))
          .filter((point) => point.created_at)
          .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
        setLines(linePoints);
      } catch (error) {
        console.error('Failed to load activity:', error);
      } finally {
        setLoading(false);
      }
    };
    loadActivity();
  }, []);

  const formatDate = useMemo(() => (value) => {
    const date = new Date(value);
    return Number.isNaN(date.getTime())
      ? ''
      : new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' }).format(date);
  }, [language]);

  if (loading) return <main className="activity-page"><p className="activity-loading">{t('loading')}</p></main>;

  return (
    <main className="activity-page">
      <header className="activity-header">
        <h1>{t('activityTitle')}</h1>
      </header>

      {announcements.length > 0 && (
        <section className="activity-section">
          <h2>{t('announcements')}</h2>
          <div className="activity-announcements">
            {announcements.map((announcement) => (
              <article key={announcement.id} className={`activity-announcement activity-announcement--${announcement.kind}`}>
                <div className="activity-announcement__kind">{t(announcement.kind)}</div>
                <h3>{announcement.title}</h3>
                <p>{announcement.message}</p>
                <time dateTime={announcement.created_at}>{formatDate(announcement.created_at)}</time>
              </article>
            ))}
          </div>
        </section>
      )}

      <section className="activity-section">
        <h2>{t('newLineAdded')}</h2>
        {lines.length === 0 ? (
          <p className="activity-empty">{t('noActivityFound')}</p>
        ) : (
          <div className="activity-list">
            {lines.map((line) => {
              const map = mapsById.get(String(line.map_id));
              return (
                <article className="activity-line" key={`${line.map_id}-${line.id}`}>
                  <div className="activity-line__dot" aria-hidden="true" />
                  <div className="activity-line__content">
                    <h3>{line.name || t('line')}</h3>
                    <p>{map?.name || t('unknownMap')}</p>
                    <time dateTime={line.created_at}>{formatDate(line.created_at)}</time>
                  </div>
                  <Link
                    className="activity-line__link"
                    to={`/db/${line.map_id}/${line.id}`}
                  >
                    {t('viewLineInDatabase')}
                  </Link>
                </article>
              );
            })}
          </div>
        )}
      </section>
    </main>
  );
};

export default Activity;
