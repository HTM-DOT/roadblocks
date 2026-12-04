import tailwindcss from '@tailwindcss/vite';
import fs from 'fs';
import path from 'path';
import { defineConfig, type Plugin } from 'vite';

/**
 * Inlines built JS and CSS assets directly into dist/index.html so the
 * offline deliverable (SINGLE_FILE=1) is a single self-contained HTML file.
 */
function singleFileOfflinePlugin(): Plugin {
  return {
    name: 'single-file-offline-html',
    apply: 'build' as const,
    enforce: 'post',
    generateBundle(_, bundle) {
      const htmlAsset = bundle['index.html'];
      if (!htmlAsset || htmlAsset.type !== 'asset' || typeof htmlAsset.source !== 'string') {
        return;
      }
      let html = htmlAsset.source;

      for (const [fileName, item] of Object.entries(bundle)) {
        if (fileName === 'index.html') continue;
        if (item.type === 'chunk' && fileName.endsWith('.js')) {
          const scriptRe = new RegExp(`<script[^>]*src=["']\\/?${fileName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["'][^>]*><\\/script>`, 'g');
          const safeCode = item.code.replace(/__VITE_PRELOAD__/g, 'void 0').replace(/<\/script/gi, '<\\/script');
          html = html.replace(scriptRe, () => `<script type="module">${safeCode}</script>`);
          delete bundle[fileName];
        } else if (item.type === 'asset' && fileName.endsWith('.css') && typeof item.source === 'string') {
          const linkRe = new RegExp(`<link[^>]*href=["']\\/?${fileName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["'][^>]*>`, 'g');
          const safeCss = item.source.replace(/<\/style/gi, '<\\/style');
          html = html.replace(linkRe, () => `<style>${safeCss}</style>`);
          delete bundle[fileName];
        }
      }
      htmlAsset.source = html;
    },
  };
}

export default defineConfig(() => {
  const isSingleFile = process.env.SINGLE_FILE === '1';

  return {
    base: isSingleFile ? '/' : './',
    plugins: [
      tailwindcss(),
      ...(isSingleFile ? [singleFileOfflinePlugin()] : []),
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build' as const,
        closeBundle(error?: Error): void {
          if (error) return;
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, { recursive: true, force: true });
          }
        },
      },
    ],
    build: {
      target: 'es2022',
      cssCodeSplit: !isSingleFile,
      ...(isSingleFile ? { assetsInlineLimit: 100000000, modulePreload: false } : {}),
      rollupOptions: {
        output: isSingleFile
          ? {
              inlineDynamicImports: true,
            }
          : {
              manualChunks(id) {
                if (id.includes('@dimforge/rapier3d-compat')) return 'rapier3d';
                return undefined;
              },
            },
      },
    },
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      hmr: process.env.DISABLE_HMR !== 'true',
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
