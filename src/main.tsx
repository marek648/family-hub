import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { ConnectPage } from './components/ConnectPage';
import './index.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {window.location.pathname === '/connect' ? <ConnectPage /> : <App />}
  </React.StrictMode>
);
