import './styles/index.css';
import { startApp } from './app/app.js';
import { t } from './i18n.js';

startApp().catch((err) => {
  console.error(err);
  const what = String(err?.stack || err).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const label = t('Erreur au démarrage : {error}', { error: '' }).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  document.body.insertAdjacentHTML('beforeend',
    `<pre style="position:fixed;inset:auto 8px 8px 8px;padding:8px;background:#fde7e9;color:#a4262c;white-space:pre-wrap;z-index:99999">${label}${what}</pre>`);
});
