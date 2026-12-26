import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import { createCodexBridgeMiddleware } from "./src/server/codexAppServerBridge";
import { createLocalResourceMiddleware } from "./src/server/localResourceMiddleware";
import { createRpcWebSocket } from "./src/server/rpcWs";
import tailwindcss from "@tailwindcss/vite";
import { spawnSync } from "node:child_process";
import { isIP } from "node:net";
import { brotliCompressSync, constants as zlib, gzipSync } from "node:zlib";
import pkg from "./package.json";
import {
  ENV_KEYS,
  PROJECT_DEFAULTS,
  readEnvValueFromFile,
  readFirstTrimmedEnv,
  readIntegerEnv,
  setEnvValues,
} from "./src/config/env";

function getWorktreeName(): string {
  const normalizedCwd = process.cwd().replace(/\\/g, "/");
  const segments = normalizedCwd.split("/").filter(Boolean);
  const worktreesIndex = segments.lastIndexOf("worktrees");
  if (worktreesIndex >= 0 && worktreesIndex + 1 < segments.length) {
    return segments[worktreesIndex + 1];
  }

  const gitDir = spawnSync("git", ["rev-parse", "--path-format=absolute", "--git-dir"], {
    cwd: process.cwd(),
    encoding: "utf8",
  });
  if (gitDir.status === 0) {
    const resolvedGitDir = gitDir.stdout.trim().replace(/\\/g, "/");
    const worktreeMarker = "/.git/worktrees/";
    const markerIndex = resolvedGitDir.indexOf(worktreeMarker);
    if (markerIndex >= 0) {
      const worktreeSegments = resolvedGitDir.slice(markerIndex + worktreeMarker.length).split("/").filter(Boolean);
      if (worktreeSegments.length > 0) {
        return worktreeSegments[0] ?? "unknown";
      }
    }
  }

  const gitCommonDir = spawnSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
    cwd: process.cwd(),
    encoding: "utf8",
  });
  if (gitCommonDir.status === 0) {
    const resolvedGitCommonDir = gitCommonDir.stdout.trim().replace(/\\/g, "/");
    if (resolvedGitCommonDir.endsWith("/.git")) {
      const commonDirSegments = resolvedGitCommonDir.split("/").filter(Boolean);
      if (commonDirSegments.length >= 2) {
        return commonDirSegments[commonDirSegments.length - 2] ?? "unknown";
      }
    }
  }

  return segments[segments.length - 1] ?? "unknown";
}

const worktreeName = getWorktreeName();
const appVersion = typeof pkg.version === "string" ? pkg.version : "unknown";

function resolveViteRollbackDebugFallback(): string {
  for (const filePath of [".env.local", ".env"]) {
    for (const key of ENV_KEYS.viteRollbackDebug) {
      const value = readEnvValueFromFile(filePath, key);
      if (value) return value;
    }
  }
  return "";
}

const viteRollbackDebugFallback = resolveViteRollbackDebugFallback();
const viteDevHost = readFirstTrimmedEnv(ENV_KEYS.viteDevHost) || PROJECT_DEFAULTS.viteDevServer.host;
const viteDevPort = readIntegerEnv(ENV_KEYS.viteDevPort) ?? PROJECT_DEFAULTS.viteDevServer.port;

export default defineConfig({
  define: {
    "import.meta.env.VITE_WORKTREE_NAME": JSON.stringify(worktreeName),
    "import.meta.env.VITE_APP_VERSION": JSON.stringify(appVersion),
    "import.meta.env.VITE_ROLLBACK_DEBUG_FALLBACK": JSON.stringify(viteRollbackDebugFallback),
  },
  server: {
    host: viteDevHost,
    port: viteDevPort,
    watch: {
      ignored: [
        '**/.omx/**',
        '**/.cursor/**',
        '**/.playwright-cli/**',
        '**/dist/**',
      ],
    },
  },
  plugins: [
    {
      name: "codes-precompress-frontend-assets",
      apply: "build",
      generateBundle: {
        // Compress the final bytes, including Vite's generated preload links.
        order: "post",
        handler(_, bundle) {
          for (const file of Object.values(bundle)) {
            if (!/\.(js|css)$/.test(file.fileName)) continue;
            const input = Buffer.from(file.type === "chunk" ? file.code : file.source);
            if (input.length < 2048) continue;
            const br = brotliCompressSync(input, { params: { [zlib.BROTLI_PARAM_QUALITY]: 5 } });
            this.emitFile({ type: "asset", fileName: file.fileName + ".br", source: br });
            this.emitFile({ type: "asset", fileName: file.fileName + ".gz", source: gzipSync(input) });
          }
        },
      },
    },
    vue(),
    tailwindcss(),
    {
      name: "codex-bridge",
      configureServer(server) {
        setEnvValues(ENV_KEYS.serverPort, String(server.config.server.port ?? viteDevPort));
        const bridge = createCodexBridgeMiddleware();
        const httpServer = server.httpServer;
        if (httpServer) {
          const { allowedHosts, host, https } = server.config.server;
          const rpc = createRpcWebSocket(bridge.dispatchRpc, (request) => {
            if (https || allowedHosts === true) return true;
            const hostname = new URL(request.headers.origin!).hostname;
            return Boolean(isIP(hostname.replace(/^\[|\]$/g, "")))
              || hostname === host || hostname === "localhost" || hostname.endsWith(".localhost")
              || allowedHosts.some((allowed) => hostname === allowed
                || (allowed.startsWith(".") && (hostname.endsWith(allowed) || hostname === allowed.slice(1))));
          });
          httpServer.on("upgrade", rpc.upgrade);
          const close = server.close.bind(server);
          server.close = async () => {
            bridge.closeEventStreams();
            await rpc.drain();
            await close();
          };
          httpServer.once("listening", () => {
            const addr = httpServer.address();
            if (addr && typeof addr === "object" && addr.port) {
              setEnvValues(ENV_KEYS.serverPort, String(addr.port));
            }
          });
        }
        server.middlewares.use(createLocalResourceMiddleware());
        server.middlewares.use(bridge);
        server.httpServer?.once("close", () => {
          bridge.dispose();
        });
      },
    },
  ],
});
