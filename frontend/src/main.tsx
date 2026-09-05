import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { Toaster } from 'react-hot-toast';
import App from './App';
import './styles/globals.css';
import './styles/studio.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <BrowserRouter>
      <App />
      <Toaster
        position="top-right"
        toastOptions={{
          style: {
            background: 'var(--theme-panel-strong)',
            color: 'var(--theme-text)',
            border: '1px solid var(--theme-border)',
            borderRadius: '8px',
          },
          success: { iconTheme: { primary: 'var(--theme-primary-soft)', secondary: 'var(--theme-panel-strong)' } },
          error:   { iconTheme: { primary: '#f87171', secondary: 'var(--theme-panel-strong)' } },
        }}
      />
    </BrowserRouter>
  </React.StrictMode>
);
