import type * as L from 'leaflet';

/** Arrow pattern used by leaflet-polylinedecorator. */
export interface TrackPlaybackPolylineDecoratorPattern {
	/** Offset of the first symbol, in pixels or as a percentage string. */
	offset?: number | string;
	/** Offset where repeating symbols stop. */
	endOffset?: number | string;
	/** Distance between repeated symbols. */
	repeat?: number | string;
	/** Symbol instance returned by a factory such as `L.Symbol.arrowHead`. */
	symbol?: L.PolylineDecoratorSymbol;
}

/** Options forwarded to `L.polylineDecorator`. */
export interface TrackPlaybackPolylineDecoratorOptions {
	/** Symbol patterns rendered along the track. */
	patterns?: TrackPlaybackPolylineDecoratorPattern[];
}

/** Decorator layer that can redraw its path while playback advances. */
export interface TrackPlaybackPolylineDecorator extends L.Layer {
	/**
	 * Replace the path used by the decorator.
	 * @param paths One path, or several paths, in Leaflet `[lat, lng]` order.
	 * @returns This decorator layer.
	 */
	setPaths(paths: L.LatLngExpression[] | L.LatLngExpression[][]): this;
}

/**
 * Playback options.
 *
 * Distance mode (`useTimestamp: false`) advances by `speed` in km/h.
 * Timestamp mode advances by the track's own timestamps and `playbackRate`.
 */
export interface TrackPlaybackOptions extends L.LayerOptions {
	/** Playback speed in kilometers per hour. Used only in distance mode. */
	speed?: number;
	/** Track line width in pixels. */
	weight?: number;
	/** Icon for the moving marker. The marker is omitted when this is unset. */
	markerIcon?: L.Icon | L.DivIcon;
	/** Arrow decoration applied to the full track. */
	polylineDecoratorOptions?: TrackPlaybackPolylineDecoratorOptions;
	/** Color of the portion already played. */
	passedLineColor?: string;
	/** Color of the portion not yet played. */
	notPassedLineColor?: string;
	/** Pan the map to keep the marker in view. Ignored when the layer is not on a map. */
	panTo?: boolean;
	/** Rotate the marker while it moves. */
	markerRotation?: boolean;
	/**
	 * Heading source.
	 * `track` follows the rendered segment bearing.
	 * `yaw` interpolates each point's `Yaw`, falling back to the track bearing when yaw is missing.
	 */
	markerRotationMode?: 'track' | 'yaw';
	/** CSS transform origin passed to leaflet-rotatedmarker. */
	markerRotationOrigin?: string;
	/** Degrees added after the computed heading. */
	markerRotationOffset?: number;
	/** Initial progress from 0 to 1. */
	progress?: number;
	/**
	 * When true, progress follows track timestamps instead of constant ground speed.
	 * Timestamps must be finite and non-decreasing, and the duration must be greater than zero.
	 */
	useTimestamp?: boolean;
	/** Timestamp-mode rate. `1` is realtime, `2` is double speed. */
	playbackRate?: number;
}

/** Geographic position in latitude/longitude order. */
export interface TrackPlaybackPosition {
	/** Latitude in degrees. */
	lat: number;
	/** Longitude in degrees. */
	lng: number;
}

/** Playback events emitted by `TrackPlayback`. Leaflet layer events remain available. */
export type TrackPlaybackEventName = 'start' | 'pause' | 'finished' | 'progress';

/** Listener for `start`, `pause`, and `finished`. */
export type TrackPlaybackLifecycleHandler = () => void;

/**
 * Listener for `progress`.
 * @param progress Elapsed time divided by duration in timestamp mode, or traveled distance divided by track length in distance mode.
 * @param position Interpolated playhead position.
 * @param trackIndex Last source vertex at or before the playhead.
 */
export type TrackPlaybackProgressHandler = (
	progress: number,
	position: L.LatLng,
	trackIndex: number,
) => void;

/** @deprecated Use the specific lifecycle or progress handler types. */
export type TrackPlaybackEventHandler = TrackPlaybackLifecycleHandler | TrackPlaybackProgressHandler;

/**
 * Source sample for one track vertex.
 * `Timestamp` is Unix time in seconds. `Yaw` is degrees clockwise from north.
 */
export interface UAVTrajectoryPoint {
	/** Unix timestamp in seconds. */
	Timestamp: number;
	/** Flight-controller mode label. */
	FlightMode: string;
	/** Latitude in degrees. */
	Lat: number;
	/** Longitude in degrees. */
	Lon: number;
	/** Altitude in meters. */
	Alt: number;
	/** Pitch in degrees. */
	Pitch: number;
	/** Heading in degrees. */
	Yaw: number;
	/** Roll in degrees. */
	Roll: number;
	/** Velocity along X in meters per second. */
	Vx: number;
	/** Velocity along Y in meters per second. */
	Vy: number;
	/** Velocity along Z in meters per second. */
	Vz: number;
	/** Remaining battery percentage. */
	BatteryRemain: number;
}

declare module 'leaflet' {
	interface Marker {
		/**
		 * Set the marker heading in degrees clockwise from north.
		 * Provided by leaflet-rotatedmarker.
		 * @param angle Heading in degrees.
		 * @returns This marker.
		 */
		setRotationAngle(angle: number): this;
		/**
		 * Set the CSS transform origin used while the marker rotates.
		 * Provided by leaflet-rotatedmarker.
		 * @param origin CSS `transform-origin` value, such as `'center'`.
		 * @returns This marker.
		 */
		setRotationOrigin(origin: string): this;
	}

	/** Symbol produced by `L.Symbol` factories in leaflet-polylinedecorator. */
	interface PolylineDecoratorSymbol {}

	namespace Symbol {
		/**
		 * Create an arrow-head symbol for leaflet-polylinedecorator.
		 * @param options Arrow size, angle, fill, and stroke style.
		 * @returns A symbol that can be placed in a decorator pattern.
		 */
		function arrowHead(options?: {
			/** Arrow length in pixels. */
			pixelSize?: number;
			/** Angle between the two sides of the arrow, in degrees. */
			headAngle?: number;
			/** Draw the arrow as a filled polygon instead of a stroke. */
			polygon?: boolean;
			/** Leaflet path style applied to the arrow. */
			pathOptions?: PathOptions;
		}): PolylineDecoratorSymbol;
	}

	/**
	 * Draw repeating symbols along one or more polylines.
	 * @param paths Positions to decorate, in Leaflet `[lat, lng]` order.
	 * @param options Symbol patterns. Omitted options use the decorator defaults.
	 * @returns The decorator layer.
	 */
	function polylineDecorator(
		paths: LatLngExpression[] | LatLngExpression[][],
		options?: TrackPlaybackPolylineDecoratorOptions,
	): Layer;
}
