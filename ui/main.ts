import { createApp } from 'vue';
import '@fontsource/jetbrains-mono/latin-400.css';
import '@fontsource/jetbrains-mono/latin-400-italic.css';
import '@fontsource/jetbrains-mono/latin-700.css';
import App from './App.vue';
import { createAppRouter } from './router.ts';
import './jobs.css';

createApp(App).use(createAppRouter()).mount('#app');
