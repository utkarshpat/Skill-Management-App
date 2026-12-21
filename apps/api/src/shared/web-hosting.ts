import express, { type Express } from 'express';
import compression from 'compression';
import { accessSync, constants, statSync, existsSync, readFileSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';

/** Opt-in same-origin hosting. Only the compiled public web directory is served. */
export function registerWebHosting(app: Express, directory: string) {
  const root = resolve(directory);
  const index = join(root, 'index.html');
  accessSync(index, constants.R_OK);
  if (!statSync(index).isFile()) throw new Error('Built web index is unavailable.');
  const sandboxPath = join(root, 'announcement-sandbox.html');
  const sandboxPolicy = existsSync(sandboxPath)
    ? /<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]+)"\s*\/?>/.exec(
        readFileSync(sandboxPath, 'utf8'),
      )?.[1]
    : undefined;

  app.use(
    // Registered after API routes: negotiate compression only for public web
    // responses. Keep immutable asset caching and the SPA's no-store policy.
    compression(),
    express.static(root, {
      index: false,
      redirect: false,
      dotfiles: 'deny',
      setHeaders(res, file) {
        if (file === sandboxPath && sandboxPolicy) {
          res.setHeader('Content-Security-Policy', sandboxPolicy + "; frame-ancestors 'self'");
          res.setHeader('Cache-Control', 'no-store');
          return;
        }
        // Only content-hashed Vite assets can safely outlive a deployment.
        res.setHeader(
          'Cache-Control',
          /[\\/]assets[\\/].+-[A-Za-z0-9_-]{8,}\.[^.]+$/.test(file)
            ? 'public, max-age=31536000, immutable'
            : 'no-cache',
        );
      },
    }),
  );
  app.use((req, res, next) => {
    // Missing assets, hidden paths, API requests and writes must never become HTML.
    // /api is handled before this middleware in createApp.
    if (
      !['GET', 'HEAD'].includes(req.method) ||
      req.path.split('/').some(segment => segment.startsWith('.')) ||
      req.path.startsWith('/assets/') ||
      req.path.startsWith('/brand/') ||
      extname(req.path) ||
      !req.accepts('html')
    ) {
      next();
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile('index.html', { root });
  });
}
