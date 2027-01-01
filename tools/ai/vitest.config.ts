import { defineConfig } from 'vitest/config';
import { dracoModule } from '../dracoModule.ts';

export default defineConfig({
  plugins: [dracoModule()],
  test: { server: { deps: { inline: [/draco_wasm_wrapper/] } }, environment: 'node', include: ['tools/ai/*.test.ts'], testTimeout: 3_600_000, hookTimeout: 60_000 },
});
