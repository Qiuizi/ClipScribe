import React from 'react';
import { createRoot } from 'react-dom/client';
import './v3/styles.css';
import './v3/theme.css';
import { AppV3 } from './v3/AppV3';

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <AppV3 />
  </React.StrictMode>
);