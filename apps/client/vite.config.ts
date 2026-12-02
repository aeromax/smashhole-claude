import { defineConfig } from 'vite';

export default defineConfig({
  server: { port: 5173, open: false },
  build: {
    target: 'es2023',
    // The game, plus the Car Prep admin page at /admin/cars/.
    rollupOptions: { input: { main: 'index.html', admin: 'admin/cars/index.html' } },
  },
});
