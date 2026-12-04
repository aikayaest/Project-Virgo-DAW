import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { VocalStudioWindow } from './vocal-studio/VocalStudioWindow';
import { ErrorBoundary } from './components/ErrorBoundary';
import { installGlobalFrontendErrorHandlers } from './utils/logger';
import './index.css';

installGlobalFrontendErrorHandlers();

const isVocalStudioWindow =
  typeof window !== 'undefined' &&
  new URLSearchParams(window.location.search).get('window') === 'vocal-studio';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary>
      {isVocalStudioWindow ? <VocalStudioWindow /> : <App />}
    </ErrorBoundary>
  </React.StrictMode>
);
