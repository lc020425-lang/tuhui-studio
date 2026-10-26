import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { MotionConfig } from 'framer-motion';
import { Toaster } from 'react-hot-toast';
import App from './App';
import './styles/globals.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <BrowserRouter>
      <MotionConfig reducedMotion="user">
        <App />
      </MotionConfig>
      <Toaster
        position="top-right"
        toastOptions={{
          style: {
            background: 'var(--bg-panel)',
            color: 'var(--fg)',
            border: '1px solid var(--line)',
            borderRadius: '10px',
            boxShadow: 'var(--shadow-md)',
            fontSize: '13px',
          },
          success: { iconTheme: { primary: 'var(--status-success)', secondary: 'var(--bg-panel)' } },
          error:   { iconTheme: { primary: 'var(--status-danger)', secondary: 'var(--bg-panel)' } },
        }}
      />
    </BrowserRouter>
  </React.StrictMode>
);
