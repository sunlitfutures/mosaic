import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import './app/scroll';
import { AppProvider, useApp } from './app/state';
import { Layout } from './app/layout';
import { Router } from './app/router';
import { IndexPage } from './pages/index-page';

// A bare URL opens The Index. The existing #/ home and all deep links stay in the workspace.
function Site() {
  const { route } = useApp();
  return route.hash ? <Layout><Router /></Layout> : <IndexPage />;
}

createRoot(document.getElementById('root')!).render(<StrictMode><AppProvider><Site /></AppProvider></StrictMode>);
