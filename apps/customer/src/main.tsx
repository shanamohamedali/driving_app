import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { SignInGate } from '@app/shared/web';
import '@app/shared/web/styles.css';
import { App } from './App.tsx';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <SignInGate
      role="customer"
      appName="Drive Book"
      googleClientId={import.meta.env.VITE_GOOGLE_CLIENT_ID}
      devLogin={import.meta.env.DEV}
    >
      <App />
    </SignInGate>
  </StrictMode>,
);
