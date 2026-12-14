import React from 'react';
import { Link, useLocation } from 'react-router-dom';
import HCaptcha from '@hcaptcha/react-hcaptcha';
import { ticketsAPI, achievementsAPI } from '../api/supabaseApi';
import { useAuthStore } from '../store/authStore';
import { useLanguage } from '../i18n';
import {
  getContactTicketAccessState,
  invokeTicketCreateIfProfileResolved,
} from './contactTicketAccess.mjs';
import './ContactUs.css';

const ticketAccessMessageKeys = {
  signed_out: 'ticketSignInRequired',
  auth_loading: 'ticketAuthChecking',
  profile_loading: 'ticketProfileChecking',
  profile_unavailable: 'ticketProfileUnavailable',
};

const createInitialFormData = (user) => ({
  reporterName: user?.username || '',
  reporterEmail: user?.email || '',
  title: '',
  category: user?.banned ? 'ban_appeal' : 'bug',
  priority: 'normal',
  message: '',
});

const ContactUs = () => {
  const { t } = useLanguage();
  const { user, authStatus, profileStatus } = useAuthStore();
  const authState = { user, authStatus, profileStatus };
  const ticketAccessState = getContactTicketAccessState(authState);
  const location = useLocation();
  const captchaRef = React.useRef(null);
  const [formData, setFormData] = React.useState(() => createInitialFormData(user));
  const [captchaToken, setCaptchaToken] = React.useState('');
  const [submissionState, setSubmissionState] = React.useState('');
  const [submissionError, setSubmissionError] = React.useState('');
  const [isSubmitting, setIsSubmitting] = React.useState(false);
  const [achievementError, setAchievementError] = React.useState(false);

  React.useEffect(() => {
    setFormData((current) => ({
      ...current,
      reporterName: current.reporterName || user?.username || '',
      reporterEmail: user?.email || '',
      category: user?.banned
        ? 'ban_appeal'
        : current.category === 'ban_appeal' ? 'bug' : current.category,
      ...(user?.banned ? { title: '', message: '' } : {}),
    }));
  }, [user?.authUserId, user?.banned, user?.email, user?.username]);

  React.useEffect(() => {
    const report = location.state?.utilityReport;
    if (!report || user?.banned) return;

    setFormData((current) => ({
      ...current,
      title: `${t('reportNade')}: ${report.pointName}`,
      category: 'other',
      message: [
        `${t('pointName')}: ${report.pointName}`,
        `${t('map')}: ${report.mapName} (ID: ${report.mapId})`,
        `${t('utilityType')}: ${t(report.utilityType === 'grenade' ? 'grenade' : report.utilityType)}`,
        `${t('team')}: ${report.team}`,
        `Utility ID: ${report.pointId}`,
        '',
        t('reportNadeTicketMessage'),
      ].join('\n'),
    }));
  }, [location.state, t, user?.banned]);

  const handleChange = (event) => {
    setSubmissionState('');
    setSubmissionError('');
    setFormData((current) => ({
      ...current,
      [event.target.name]: event.target.value,
    }));
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    setAchievementError(false);
    setSubmissionState('');
    setSubmissionError('');

    const currentAuthState = useAuthStore.getState();
    const currentTicketAccessState = getContactTicketAccessState(currentAuthState);
    if (currentTicketAccessState !== 'ready') {
      setSubmissionState('error');
      setSubmissionError(t(ticketAccessMessageKeys[currentTicketAccessState]));
      return;
    }

    if (!captchaToken) {
      setSubmissionState('captcha');
      return;
    }

    setIsSubmitting(true);
    try {
      const ticketCreation = invokeTicketCreateIfProfileResolved(
        useAuthStore.getState(),
        () => ticketsAPI.create({
          reporterName: formData.reporterName.trim(),
          title: formData.title.trim(),
          category: formData.category,
          priority: formData.priority,
          message: formData.message.trim(),
        }, captchaToken),
      );
      if (ticketCreation.accessState !== 'ready') {
        setSubmissionState('error');
        setSubmissionError(t(ticketAccessMessageKeys[ticketCreation.accessState]));
        return;
      }
      await ticketCreation.request;

      setSubmissionState('saved');
      setFormData(createInitialFormData(user));
      if (user?.authUserId) {
        try {
          await achievementsAPI.unlock('ticket');
        } catch (error) {
          console.error('Could not unlock ticket achievement:', error);
          setAchievementError(true);
        }
      }
    } catch (error) {
      console.error('Could not create support ticket:', error);
      setSubmissionState('error');
      setSubmissionError(t('ticketSaveError'));
    } finally {
      captchaRef.current?.resetCaptcha();
      setCaptchaToken('');
      setIsSubmitting(false);
    }
  };

  return (
    <div className="contact-page">
      <div className="contact-container">
        <h1>{t('contactTitle') || t('contact')}</h1>
        <p className="contact-intro">{t('contactPageIntro')}</p>

        <div className="contact-content">
          <div className="contact-form-section">
            <h2>{t('sendMessageTitle')}</h2>
            {ticketAccessState !== 'ready' ? (
              <p className="form-note" role="note">
                {t(ticketAccessMessageKeys[ticketAccessState])}
                {ticketAccessState === 'signed_out' && (
                  <> {' '}<Link to="/login">{t('login')}</Link></>
                )}
              </p>
            ) : (
            <form onSubmit={handleSubmit} className="contact-form">
              <p className="form-note ticket-warning" role="note">
                {t('ticketStorageNotice')}
                {' '}
                <Link to="/privacy">{t('privacyPolicy')}</Link>
              </p>
              {submissionState === 'saved' && (
                <p className="form-result" role="status">
                  {t('ticketCreated')}
                  {user && <> {' '}<Link to="/my-tickets">{t('myTickets')}</Link></>}
                </p>
              )}
              {submissionState === 'captcha' && (
                <p className="form-result form-result--error" role="alert">{t('ticketCaptchaRequired')}</p>
              )}
              {submissionState === 'error' && (
                <p className="form-result form-result--error" role="alert">
                  {submissionError || t('ticketSaveError')}
                </p>
              )}
              {achievementError && (
                <p className="form-result form-result--error" role="alert">
                  {t('ticketAchievementError')}
                </p>
              )}

              <div className="form-group">
                <label htmlFor="reporterName">{t('name')}</label>
                <input
                  type="text"
                  id="reporterName"
                  name="reporterName"
                  value={formData.reporterName}
                  onChange={handleChange}
                  maxLength={80}
                  autoComplete="name"
                  placeholder={t('yourName')}
                />
                <small>{t('optional')}</small>
              </div>

              <div className="form-group">
                <label htmlFor="reporterEmail">{t('email')}</label>
                <input
                  type="email"
                  id="reporterEmail"
                  name="reporterEmail"
                  value={formData.reporterEmail}
                  onChange={handleChange}
                  maxLength={254}
                  autoComplete="email"
                  placeholder={t('yourEmail')}
                  required
                  readOnly={Boolean(user)}
                />
                <small>{t('ticketAccountEmailNotice')}</small>
              </div>

              <div className="form-group">
                <label htmlFor="title">{t('subject')}</label>
                <input
                  type="text"
                  id="title"
                  name="title"
                  value={formData.title}
                  onChange={handleChange}
                  required
                  maxLength={120}
                  placeholder={t('subjectPlaceholder')}
                />
              </div>

              <div className="form-group">
                <label htmlFor="category">{t('ticketCategory')}</label>
                <select
                  id="category"
                  name="category"
                  value={formData.category}
                  onChange={handleChange}
                >
                  {user?.banned ? (
                    <option value="ban_appeal">{t('ban_appeal')}</option>
                  ) : (
                    <>
                      <option value="bug">{t('bug')}</option>
                      <option value="feature">{t('feature')}</option>
                      <option value="account">{t('account')}</option>
                      <option value="other">{t('other')}</option>
                    </>
                  )}
                </select>
              </div>

              <div className="form-group">
                <label htmlFor="priority">{t('priority')}</label>
                <select
                  id="priority"
                  name="priority"
                  value={formData.priority}
                  onChange={handleChange}
                >
                  <option value="normal">{t('normal')}</option>
                  <option value="high">{t('high')}</option>
                  <option value="urgent">{t('urgent')}</option>
                </select>
              </div>

              <div className="form-group">
                <label htmlFor="message">{t('message')}</label>
                <textarea
                  id="message"
                  name="message"
                  value={formData.message}
                  onChange={handleChange}
                  required
                  maxLength={5000}
                  placeholder={t('messagePlaceholder')}
                  rows="6"
                />
              </div>

              <p className="form-note">
                {t('hcaptchaTicketDisclosure')}
                <a href="https://www.hcaptcha.com/privacy" target="_blank" rel="noopener noreferrer">
                  hCaptcha {t('privacyPolicy').toLowerCase()}
                </a>
              </p>
              <div className="form-group">
                <div className="captcha-widget">
                  <HCaptcha
                    ref={captchaRef}
                    sitekey="f0d01e14-76a0-4cee-be80-171ae994962c"
                    onVerify={setCaptchaToken}
                    onExpire={() => setCaptchaToken('')}
                  />
                </div>
              </div>

              <button type="submit" className="submit-btn" disabled={isSubmitting}>
                {isSubmitting ? t('saving') : t('submitTicket')}
              </button>
            </form>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default ContactUs;
