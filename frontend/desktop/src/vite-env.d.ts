/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Override the backend base URL (default http://127.0.0.1:7410). */
  readonly VITE_BACKEND_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
