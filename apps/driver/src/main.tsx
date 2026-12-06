import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { SignInGate } from '@app/shared/web';
import '@app/shared/web/styles.css';
import { App } from './App.tsx';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <SignInGate role="driver" logo={`${import.meta.env.BASE_URL}icon-192.png`} appName="Povaam Driver">
      <App />
    </SignInGate>
  </StrictMode>,
);
