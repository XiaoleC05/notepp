/// <reference types="vite/client" />

import type { NoteppApi } from '../shared/api';

declare global {
  interface Window {
    notepp: NoteppApi;
  }
}

export {};
