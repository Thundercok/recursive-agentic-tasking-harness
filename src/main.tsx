import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './index.css';
import { installApiToken } from './engine/apiToken';
import { applyLook, readLook } from './engine/look';

installApiToken();
applyLook(readLook(typeof localStorage === 'undefined' ? null : localStorage), false);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
