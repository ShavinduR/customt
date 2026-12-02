import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { PwaProvider } from './context/PwaContext';
import { initNativeApp } from './native/platform';
import ErrorBoundary, { reloadOnceForNewVersion } from './components/ErrorBoundary';
import './index.css';

initNativeApp();

// Vite reports a failed download of a lazily loaded file here (e.g. an old tab after a deploy): reload once.
window.addEventListener('vite:preloadError', (event) => {
  if (reloadOnceForNewVersion()) event.preventDefault();
});

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <ErrorBoundary variant="root">
      <PwaProvider>
        <App />
      </PwaProvider>
    </ErrorBoundary>
  </StrictMode>
);
