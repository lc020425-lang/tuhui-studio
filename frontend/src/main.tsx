import React from 'react';
import ReactDOM from 'react-dom/client';
import { createBrowserRouter, RouterProvider } from 'react-router-dom';
import { Toaster } from 'react-hot-toast';
import App from './App';
import './styles/globals.css';
import './styles/studio.css';

// Data router owns push/replace/POP blocking for unsaved creation inputs.
// Installed router API only; no dependency or browser-history monkeypatch.
const router=createBrowserRouter([{path:'*',element:<>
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
  </>}]);
ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode><RouterProvider router={router} /></React.StrictMode>,
);
