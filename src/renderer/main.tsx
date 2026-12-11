import React from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import './lib/rust-bridge';
import './lib/preview-bridge';
import { App } from './App';

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
