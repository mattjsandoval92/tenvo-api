// Replit preview and published /admin share the same authenticated application.
import React from 'react';
import {createRoot} from 'react-dom/client';
import {App} from '../../api-server/admin/src/App';
import '../../api-server/admin/src/styles/theme.css';
createRoot(document.getElementById('root')!).render(<React.StrictMode><App/></React.StrictMode>);
