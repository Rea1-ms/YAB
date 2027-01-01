import { mount } from 'svelte';
import './shared/styles/app.css';
import App from './app/App.svelte';
import { ws } from './shared/api/ws';

const app = mount(App, { target: document.getElementById('app')! });
ws.connect();

export default app;
