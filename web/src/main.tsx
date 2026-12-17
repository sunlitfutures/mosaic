import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import './app/scroll';
import { AppProvider } from './app/state';
import { Layout } from './app/layout';
import { Router } from './app/router';

createRoot(document.getElementById('root')!).render(<StrictMode><AppProvider><Layout><Router /></Layout></AppProvider></StrictMode>);
