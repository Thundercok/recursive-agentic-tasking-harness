import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './index.css';
import { installApiToken } from './engine/apiToken';
import { showSavedLook } from './engine/look';

installApiToken();
showSavedLook(typeof localStorage === 'undefined' ? null : localStorage);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
