const PROFILE_RESOLUTION_MESSAGES = {
  en: {
    not_found: 'An Auth session is present, but no linked profile was found. Profile-based features are unavailable. Contact support.',
    reconciliation_required: 'An Auth session is present, but the existing profile needs manual reconciliation. No automatic email-based link was made. Contact support.',
    identity_conflict: 'An Auth session is present, but the profile identity could not be verified. Profile-based features are unavailable. Contact support.',
    technical_error: 'An Auth session is present, but a technical error prevented profile verification. Try again later.',
  },
  fr: {
    not_found: 'Une session Auth est présente, mais aucun profil lié n’a été trouvé. Les fonctions liées au profil sont indisponibles. Contactez le support.',
    reconciliation_required: 'Une session Auth est présente, mais le profil existant doit être rapproché manuellement. Aucun rattachement automatique par e-mail n’a été effectué. Contactez le support.',
    identity_conflict: 'Une session Auth est présente, mais l’identité du profil n’a pas pu être vérifiée. Les fonctions liées au profil sont indisponibles. Contactez le support.',
    technical_error: 'Une session Auth est présente, mais une erreur technique empêche la vérification du profil. Réessayez plus tard.',
  },
  ru: {
    not_found: 'Сессия Auth существует, но связанный профиль не найден. Функции профиля недоступны. Обратитесь в службу поддержки.',
    reconciliation_required: 'Сессия Auth существует, но существующий профиль требует ручного сопоставления. Автоматическая привязка по электронной почте не выполнялась. Обратитесь в службу поддержки.',
    identity_conflict: 'Сессия Auth существует, но подтвердить личность профиля не удалось. Функции профиля недоступны. Обратитесь в службу поддержки.',
    technical_error: 'Сессия Auth существует, но из-за технической ошибки профиль не удалось проверить. Попробуйте позже.',
  },
  es: {
    not_found: 'Hay una sesión de Auth, pero no se encontró ningún perfil vinculado. Las funciones del perfil no están disponibles. Contacta con soporte.',
    reconciliation_required: 'Hay una sesión de Auth, pero tu perfil existente requiere una conciliación manual. No se vinculó automáticamente por correo electrónico. Contacta con soporte.',
    identity_conflict: 'Hay una sesión de Auth, pero no se pudo verificar la identidad del perfil. Las funciones del perfil no están disponibles. Contacta con soporte.',
    technical_error: 'Hay una sesión de Auth, pero un error técnico impide verificar el perfil. Inténtalo más tarde.',
  },
  zh: {
    not_found: '当前存在 Auth 会话，但未找到关联的个人资料。个人资料相关功能暂不可用。请联系支持团队。',
    reconciliation_required: '当前存在 Auth 会话，但现有个人资料需要人工核对。系统未按电子邮件自动关联。请联系支持团队。',
    identity_conflict: '当前存在 Auth 会话，但无法验证个人资料身份。个人资料相关功能暂不可用。请联系支持团队。',
    technical_error: '当前存在 Auth 会话，但技术错误导致无法验证个人资料。请稍后重试。',
  },
};

export const getProfileResolutionMessage = (status, language) => (
  PROFILE_RESOLUTION_MESSAGES[language]?.[status]
  || PROFILE_RESOLUTION_MESSAGES.en[status]
  || null
);
