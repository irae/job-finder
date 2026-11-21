/// <reference types="vite/client" />

export const env = {
  get production() { return import.meta.env.PROD; },
};
