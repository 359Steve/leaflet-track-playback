import L from 'leaflet';
import type { TrackPlaybackPolylineDecoratorOptions } from './types';

/**
 * Default arrow decoration drawn along the full track.
 * @returns Decorator options with one repeating arrow-head pattern.
 */
export function defaultDecoratorOptions(): TrackPlaybackPolylineDecoratorOptions {
	return {
		patterns: [
			{
				offset: 30,
				repeat: 60,
				symbol: L.Symbol.arrowHead({
					pixelSize: 5,
					headAngle: 75,
					polygon: false,
					pathOptions: { stroke: true, weight: 3, color: '#fff' },
				}),
			},
		],
	};
}

/**
 * Convert `[lng, lat]` coordinates to Leaflet `[lat, lng]` positions.
 * @param coordinates Positions in longitude, latitude order.
 * @returns The same positions in Leaflet order.
 */
export function toLatLngPath(coordinates: number[][]): L.LatLngTuple[] {
	return coordinates.map(([lng, lat]) => [lat, lng]);
}

/**
 * Restrict a number to the closed interval from 0 to 1.
 * @param value Value to restrict.
 * @returns `value` clamped to `0` through `1`.
 */
export function clamp01(value: number): number {
	return Math.max(0, Math.min(1, value));
}

/**
 * Wrap a heading into the half-open interval `[0, 360)`.
 * @param angle Heading in degrees. Negative values wrap forward.
 * @returns Equivalent heading from `0` up to, but not including, `360`.
 */
export function normalizeAngle(angle: number): number {
	return ((angle % 360) + 360) % 360;
}

/**
 * Screen bearing of a segment, in degrees clockwise from north.
 * The map CRS is used so the icon matches the drawn polyline rather than a great-circle bearing.
 * @param start Segment start in `[lng, lat]` order.
 * @param end Segment end in `[lng, lat]` order.
 * @param target Map whose CRS is used. A layer group, or `null`, uses `EPSG:3857`.
 * @returns Bearing in degrees clockwise from north.
 */
export function projectedBearing(start: number[], end: number[], target: L.Map | L.LayerGroup | null): number {
	const crs = (target instanceof L.Map ? target.options.crs : undefined) ?? L.CRS.EPSG3857;
	const startPoint = crs.latLngToPoint(L.latLng(start[1], start[0]), 0);
	const endPoint = crs.latLngToPoint(L.latLng(end[1], end[0]), 0);

	return (Math.atan2(endPoint.x - startPoint.x, startPoint.y - endPoint.y) * 180) / Math.PI;
}

/**
 * Largest index whose value is less than or equal to `target`.
 * @param values Sorted numeric samples.
 * @param target Value to locate.
 * @returns Index of the last sample at or before `target`.
 */
export function greatestIndexAtOrBefore(values: readonly number[], target: number): number {
	let left = 0;
	let right = values.length - 1;

	while (left < right) {
		const mid = Math.ceil((left + right) / 2);
		if (values[mid] <= target) left = mid;
		else right = mid - 1;
	}

	return left;
}

/**
 * Wait for a number of milliseconds.
 * @param milliseconds Delay length. Zero still yields one timer turn.
 * @returns Promise that resolves after the delay.
 */
export function delay(milliseconds: number): Promise<void> {
	return new Promise((resolve) => {
		setTimeout(resolve, milliseconds);
	});
}
