import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import dts from 'vite-plugin-dts';

const root = fileURLToPath(new URL('.', import.meta.url));
const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as {
	peerDependencies?: Record<string, string>;
};

const external = Object.keys(pkg.peerDependencies ?? {});

export default defineConfig({
	build: {
		lib: {
			entry: resolve(root, 'src/index.ts'),
			name: 'LeafletTrackPlayback',
			formats: ['es', 'cjs', 'umd'],
			fileName: (format) => {
				if (format === 'es') return 'leaflet-track-playback.js';
				if (format === 'cjs') return 'leaflet-track-playback.cjs';
				return 'leaflet-track-playback.umd.js';
			},
		},
		sourcemap: true,
		emptyOutDir: true,
		rollupOptions: {
			external,
			output: {
				globals: {
					leaflet: 'L',
					'@turf/turf': 'turf',
					'leaflet-polylinedecorator': 'L',
				},
				exports: 'named',
			},
		},
	},
	plugins: [
		dts({
			tsconfigPath: resolve(root, 'tsconfig.src.json'),
			include: ['src'],
			rollupTypes: true,
			insertTypesEntry: true,
		}),
	],
});
