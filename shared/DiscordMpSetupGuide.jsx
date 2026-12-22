import React, { useEffect, useState } from 'react';
import './DiscordMpSetupGuide.css';
import step1Image from './discord-mp-setup/step-1.png';
import step2Image from './discord-mp-setup/step-2.png';
import step3Image from './discord-mp-setup/step-3.png';
import step4Image from './discord-mp-setup/step-4.png';

const DISCORD_INSTALL_URL = 'https://discord.com/oauth2/authorize?client_id=1584557578992615447';

const DiscordMpSetupGuide = ({ t }) => {
  const [isOpen, setIsOpen] = useState(false);
  const [understood, setUnderstood] = useState(false);

  useEffect(() => {
    if (!isOpen) return undefined;

    const handleKeyDown = (event) => {
      if (event.key === 'Escape') setIsOpen(false);
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isOpen]);

  const steps = [
    { image: step1Image, title: t('discordSetupStep1Title'), description: t('discordSetupStep1Description') },
    { image: step2Image, title: t('discordSetupStep2Title'), description: t('discordSetupStep2Description') },
    { image: step3Image, title: t('discordSetupStep3Title'), description: t('discordSetupStep3Description') },
    { image: step4Image, title: t('discordSetupStep4Title'), description: t('discordSetupStep4Description') },
  ];

  return (
    <>
      <button
        className="btn-primary profile-actions__link"
        type="button"
        onClick={() => {
          setUnderstood(false);
          setIsOpen(true);
        }}
      >
        🤖 {t('discordSetupOpen')}
      </button>
      {isOpen && (
        <div
          className="discord-setup__backdrop"
          onClick={(event) => {
            if (event.target === event.currentTarget) setIsOpen(false);
          }}
        >
          <section
            className="discord-setup"
            role="dialog"
            aria-modal="true"
            aria-labelledby="discord-setup-title"
          >
            <header className="discord-setup__header">
              <div>
                <h2 id="discord-setup-title">{t('discordSetupTitle')}</h2>
                <p>{t('discordSetupIntro')}</p>
              </div>
              <button
                className="discord-setup__close"
                type="button"
                aria-label={t('discordSetupClose')}
                onClick={() => setIsOpen(false)}
              >
                ×
              </button>
            </header>

            <ol className="discord-setup__steps">
              {steps.map(({ image, title, description }, index) => (
                <li className="discord-setup__step" key={title}>
                  <div className="discord-setup__step-copy">
                    <span className="discord-setup__number">{index + 1}</span>
                    <div>
                      <h3>{title}</h3>
                      <p>{description}</p>
                    </div>
                  </div>
                  <img src={image} alt={description} />
                </li>
              ))}
            </ol>

            <p className="discord-setup__notice">{t('discordSetupNotice')}</p>

            <label className="discord-setup__confirmation">
              <input
                checked={understood}
                onChange={(event) => setUnderstood(event.target.checked)}
                type="checkbox"
              />
              <span>{t('discordSetupUnderstood')}</span>
            </label>

            <footer className="discord-setup__footer">
              {understood ? (
                <a
                  className="btn-primary discord-setup__authorize"
                  href={DISCORD_INSTALL_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {t('discordSetupAuthorize')}
                </a>
              ) : (
                <button className="btn-primary discord-setup__authorize" type="button" disabled>
                  {t('discordSetupAuthorize')}
                </button>
              )}
            </footer>
          </section>
        </div>
      )}
    </>
  );
};

export default DiscordMpSetupGuide;
