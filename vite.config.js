import { defineConfig } from 'vite';
import basicSsl from '@vitejs/plugin-basic-ssl';

// `vite --https` serves over TLS so a phone on the LAN gets a secure context
// (WebGPU, AudioWorklet and the gyroscope all require one).
const https = process.argv.includes('--https');

export default defineConfig({
  plugins: https ? [basicSsl()] : [],
  server: { port: 3000, host: true },
  preview: { port: Number(process.env.PORT) || 3000, host: true },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 2400,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/three/examples')) return 'three-addons';
          if (id.includes('node_modules/three')) return 'three';
          return undefined;
        }
      }
    }
  },
  optimizeDeps: { include: ['three/webgpu', 'three/tsl'] }
});
