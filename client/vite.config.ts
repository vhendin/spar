import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

// In development the page comes from Vite and everything else from the game server.
const gameServer = 'http://localhost:8080';

const BIOMES = fileURLToPath(new URL('../defs/biomes.json', import.meta.url));

/**
 * The Forest panel's "Save to defs" (F3, then Y): new chances for the vegetation rules,
 * written into defs/biomes.json. Only on the dev server and only from this computer, and
 * only the chances change: the rules, their order and their land cover names stay as they are.
 */
function saveForest(): Plugin {
  return {
    name: 'spar-save-forest',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/__spar/forest', (req, res) => {
        const answer = (status: number, text: string): void => {
          res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' }).end(text);
        };
        const from = req.socket.remoteAddress ?? '';
        if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(from)) return answer(403, 'Only from this computer.');
        if (req.method !== 'POST') return answer(405, 'POST only.');
        let body = '';
        req.setEncoding('utf8');
        req.on('data', (chunk: string) => {
          body += chunk;
          if (body.length > 1 << 18) req.destroy();
        });
        req.on('end', () => {
          void (async () => {
            const text = await readFile(BIOMES, 'utf8');
            const defs = JSON.parse(text) as { rules: { biomes: Record<string, number> }[] };
            let chances: unknown;
            try {
              chances = (JSON.parse(body) as { biomes?: unknown }).biomes;
            } catch {
              return answer(400, 'Not JSON.');
            }
            if (!Array.isArray(chances) || chances.length !== defs.rules.length) return answer(400, 'One set of chances per rule, please.');
            for (const [i, rule] of defs.rules.entries()) {
              const next = chances[i] as Record<string, unknown> | null;
              const names = Object.keys(rule.biomes);
              if (!next || typeof next !== 'object' || Object.keys(next).length !== names.length) return answer(400, `Rule ${i}: other land cover than defs/ has.`);
              for (const name of names) {
                const v = next[name];
                if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 10) return answer(400, `Rule ${i}, ${name}: not a chance.`);
                rule.biomes[name] = v;
              }
            }
            // Only the chance blocks are rewritten, so the rest keeps its look (1.0 stays 1.0).
            const blocks = /^( *)"biomes": \{[^{}]*\}/gm;
            if ((text.match(blocks) ?? []).length !== defs.rules.length) return answer(500, 'defs/biomes.json has a look this cannot keep.');
            let n = 0;
            const written = text.replace(blocks, (_, indent: string) => {
              const lines = Object.entries(defs.rules[n++]!.biomes).map(([name, v]) => `${indent}  ${JSON.stringify(name)}: ${v}`);
              return `${indent}"biomes": {\n${lines.join(',\n')}\n${indent}}`;
            });
            await writeFile(BIOMES, written);
            answer(200, 'Saved.');
          })().catch((err: unknown) => answer(500, err instanceof Error ? err.message : String(err)));
        });
      });
    },
  };
}

export default defineConfig({
  build: { target: 'esnext' },
  plugins: [saveForest()],
  server: {
    host: true,
    proxy: {
      '/ws': { target: gameServer, ws: true },
      '/regions': gameServer,
      // xfwd tells the server who is really asking: only the host may make areas.
      '/api': { target: gameServer, xfwd: true },
    },
  },
});
