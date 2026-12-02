import * as turf from '@turf/turf';
import L from 'leaflet';
import 'leaflet-polylinedecorator';

import type {
	TrackPlaybackLifecycleHandler,
	TrackPlaybackOptions,
	TrackPlaybackPolylineDecorator,
	TrackPlaybackPolylineDecoratorOptions,
	TrackPlaybackProgressHandler,
	UAVTrajectoryPoint,
} from './types';
import { clamp01, defaultDecoratorOptions, delay, greatestIndexAtOrBefore, normalizeAngle, projectedBearing, toLatLngPath } from './TrackPlaybackUtil';

/** Turf line used for geodesic length and slicing. Coordinates are `[lng, lat]`. */
type TrackLine = ReturnType<typeof turf.lineString>;

/** Playback options after defaults have been filled in. */
type ResolvedTrackPlaybackOptions = Omit<
	TrackPlaybackOptions,
	'markerIcon' | 'polylineDecoratorOptions'
> &
	Required<
		Pick<
			TrackPlaybackOptions,
			| 'speed'
			| 'weight'
			| 'passedLineColor'
			| 'notPassedLineColor'
			| 'panTo'
			| 'markerRotation'
			| 'markerRotationMode'
			| 'markerRotationOrigin'
			| 'markerRotationOffset'
			| 'progress'
			| 'useTimestamp'
			| 'playbackRate'
		>
	> & {
		markerIcon?: L.Icon | L.DivIcon;
		polylineDecoratorOptions: TrackPlaybackPolylineDecoratorOptions;
	};

const DIRECTION_EPSILON = 1e-12;

/** Listeners registered for the player's own playback events. */
type PlaybackListeners = {
	start: TrackPlaybackLifecycleHandler[];
	pause: TrackPlaybackLifecycleHandler[];
	finished: TrackPlaybackLifecycleHandler[];
	progress: TrackPlaybackProgressHandler[];
};

/**
 * Leaflet layer that plays a geographic track.
 *
 * The layer can run at a constant ground speed or follow per-point Unix timestamps.
 * Passed and remaining portions are drawn as separate polylines, with an optional rotating marker.
 */
export class TrackPlayback extends L.Layer {
	/** Track line in `[lng, lat]` order. */
	private readonly track: TrackLine;

	/** Cumulative geodesic distance at each vertex, in kilometers. */
	private readonly distanceSlice: number[];

	/** Total geodesic length, in kilometers. */
	private readonly distance: number;

	/** Progress requested before the layer was mounted. */
	private readonly initProgress: number | undefined;

	/** Whether the timestamp series can drive playback. */
	private readonly timestampsAreValid: boolean;

	/** Per-vertex timestamps converted from Unix seconds to milliseconds. */
	private readonly timestamps: number[];

	/** Per-vertex heading in degrees. */
	private readonly yaws: number[];

	/** Timestamp-mode duration, in milliseconds. Zero when timestamps are unusable. */
	private readonly playbackDuration: number;

	/** Playback listeners kept separately from Leaflet layer events. */
	private listeners: PlaybackListeners;

	/** Invalidates a pending `setSpeed` call when a newer call or removal wins. */
	private speedChangeToken = 0;

	/** RAF timestamp at which the current distance-mode segment started. */
	private startTimestamp: number | null = null;

	/** Distance traveled in the current distance-mode run, in kilometers. */
	private walkedDistance = 0;

	/** Distance at which the current distance-mode timing segment started. */
	private walkedDistanceTemp = 0;

	/** Vertex at or immediately before the current playback position. */
	private trackIndex = 0;

	/** Current marker position in Leaflet `[lat, lng]` order. */
	private markerPoint: L.LatLngTuple = [0, 0];

	/** Timestamp-mode multiplier. */
	private playbackRate: number;

	/** Timestamp-mode elapsed time, in milliseconds. */
	private playbackElapsed = 0;

	/** Elapsed time captured when the current timestamp-mode segment started. */
	private playbackStartElapsed = 0;

	/** RAF timestamp at which the current timestamp-mode segment started. */
	private playbackStartTimestamp: number | null = null;

	/** Identifier of the pending animation frame, or `null` when none is scheduled. */
	private animationFrameId: number | null = null;

	/** Distance used the last time the marker heading was calculated. */
	private lastDirectionDistance = Number.NaN;

	/** True while timestamp mode is active. */
	private useTimestamp: boolean;

	/** Resolved playback and style options, including defaults. */
	options: ResolvedTrackPlaybackOptions;

	/** Map or layer group currently hosting the rendered track. */
	map: L.Map | L.LayerGroup | null = null;

	/** Moving marker, or `null` when no icon is set or the player is unmounted. */
	marker: L.Marker | null = null;
	/** Polyline drawn from the playhead to the end of the track. */
	notPassedLine: L.Polyline | null = null;
	/** Polyline drawn from the start of the track to the playhead. */
	passedLine: L.Polyline | null = null;
	/** Arrow decoration following the visible track. */
	polylineDecorator: TrackPlaybackPolylineDecorator | null = null;

	/** True after the visual layers have been created. */
	addedToMap = false;

	/** True while playback is paused. */
	isPaused = true;
	/** True after the playhead reaches the end, until replay, seeking away, or removal. */
	finished = false;

	/**
	 * Create a track player.
	 * The track is validated and prepared here, but nothing is drawn until the layer is added.
	 * @param track At least two trajectory samples. `Lat` and `Lon` must be finite.
	 * @param options Playback and style options. Omitted values use the player defaults.
	 */
	constructor(track: UAVTrajectoryPoint[], options: TrackPlaybackOptions = {}) {
		super();

		if (track.length < 2) {
			throw new RangeError('TrackPlayback requires at least two track points.');
		}

		for (const point of track) {
			if (!Number.isFinite(point.Lat) || !Number.isFinite(point.Lon)) {
				throw new RangeError('TrackPlayback track points must contain finite Lat and Lon values.');
			}
		}

		const coordinates = track.map(({ Lat, Lon }) => [Lon, Lat] as [number, number]);
		this.track = turf.lineString(coordinates);
		this.distanceSlice = [0];

		const coords = this.track.geometry.coordinates;
		for (let i = 1; i < coords.length; i++) {
			this.distanceSlice[i] = this.distanceSlice[i - 1] + turf.distance(coords[i - 1], coords[i]);
		}

		this.distance = this.distanceSlice[this.distanceSlice.length - 1];
		this.useTimestamp = options.useTimestamp ?? false;
		this.playbackRate = this.assertPositive('playbackRate', options.playbackRate ?? 1);

		this.timestamps = track.map(({ Timestamp }) => Timestamp * 1000);
		this.yaws = track.map(({ Yaw }) => Yaw);
		this.playbackDuration = this.timestamps[this.timestamps.length - 1] - this.timestamps[0];
		this.timestampsAreValid = this.computeTimestampsAreValid();

		if (this.useTimestamp && !this.timestampsAreValid) {
			throw new RangeError(
				'TrackPlayback timestamps must be finite, ordered, and span a duration greater than zero.',
			);
		}

		const progress = options.progress ?? 0;
		this.assertUnitInterval('progress', progress);
		const speed = this.assertPositive('speed', options.speed ?? 600);

		this.options = {
			speed,
			weight: options.weight ?? 8,
			markerIcon: options.markerIcon,
			polylineDecoratorOptions: options.polylineDecoratorOptions ?? defaultDecoratorOptions(),
			passedLineColor: options.passedLineColor ?? '#0000ff',
			notPassedLineColor: options.notPassedLineColor ?? '#ff0000',
			panTo: options.panTo ?? true,
			markerRotationOrigin: options.markerRotationOrigin ?? 'center',
			markerRotationOffset: options.markerRotationOffset ?? 0,
			markerRotationMode: options.markerRotationMode ?? 'track',
			markerRotation: options.markerRotation ?? true,
			progress,
			useTimestamp: this.useTimestamp,
			playbackRate: this.playbackRate,
		};

		this.initProgress = options.progress;
		this.listeners = { start: [], pause: [], finished: [], progress: [] };
	}

	/**
	 * Add the playback layer to a map or to a layer group.
	 * Adding it to a group that is not yet on a map still creates the child layers.
	 * @param map Map or layer group that will host the player.
	 * @returns This player.
	 */
	addTo(map: L.Map | L.LayerGroup): this {
		if (this.addedToMap) return this;

		super.addTo(map as L.Map);
		if (!this.addedToMap) {
			this.mount(map);
		}

		return this;
	}

	/**
	 * Leaflet hook for `map.addLayer`.
	 * @param map Map the layer is being added to.
	 * @returns This player.
	 */
	onAdd(map: L.Map): this {
		this.mount(map);
		return this;
	}

	/**
	 * Leaflet hook for `map.removeLayer`.
	 * @returns This player.
	 */
	onRemove(): this {
		this.unmount();
		return this;
	}

	/**
	 * Remove the layer and reset playback to its initial progress.
	 * Style options, speed, and rate are preserved.
	 * @returns This player.
	 */
	remove(): this {
		if (this._map) {
			this._map.removeLayer(this);
			return this;
		}

		if (this.map && this.map.hasLayer(this)) {
			this.map.removeLayer(this);
		}

		this.unmount();
		return this;
	}

	/**
	 * Start or resume playback. Starting at either end replays from the beginning.
	 * Does nothing when the player is not mounted or is already playing.
	 */
	start(): void {
		if ((!this.isPaused && !this.finished) || !this.addedToMap) return;

		if (this.options.progress === 0 || this.options.progress === 1) {
			this.resetPlaybackClock();
			this.options.progress = 0;
			this.playAction(true);
		}

		this.isPaused = false;
		this.finished = false;
		this.armPlaybackClock();
		this.startAction();
		this.emitLifecycle('start');
	}

	/**
	 * Pause playback and keep the current position.
	 * Does nothing when playback is already paused or finished.
	 */
	pause(): void {
		if (this.isPaused || this.finished) return;

		this.captureRunningProgress();
		this.isPaused = true;
		this.cancelAnimation();
		this.playAction(true);
		this.emitLifecycle('pause');
	}

	/**
	 * Largest vertex index whose timestamp is still at or before `elapsed`.
	 * The result is not clamped, so a finished track returns the final vertex.
	 * @param elapsed Elapsed timestamp-mode time, in milliseconds.
	 * @returns Index of the last vertex at or before that time.
	 */
	private getTrackIndexByElapsed(elapsed: number): number {
		return greatestIndexAtOrBefore(this.timestamps, this.timestamps[0] + elapsed);
	}

	/**
	 * Largest vertex index whose cumulative distance is still at or before `distance`.
	 * @param distance Traveled distance, in kilometers.
	 * @returns Index of the last vertex at or before that distance.
	 */
	private getTrackIndexByDistance(distance: number): number {
		return greatestIndexAtOrBefore(this.distanceSlice, distance);
	}

	/**
	 * Distance corresponding to a timestamp-mode elapsed time.
	 * Equal timestamps jump to the later vertex instead of interpolating backwards.
	 * @param elapsed Elapsed timestamp-mode time, in milliseconds.
	 * @returns Traveled geodesic distance, in kilometers.
	 */
	private getDistanceByElapsed(elapsed: number): number {
		if (elapsed <= 0) return 0;
		if (elapsed >= this.playbackDuration) return this.distance;

		const targetTime = this.timestamps[0] + elapsed;
		const index = Math.min(
			greatestIndexAtOrBefore(this.timestamps, targetTime),
			this.timestamps.length - 2,
		);
		const timeSpan = this.timestamps[index + 1] - this.timestamps[index];

		if (timeSpan <= 0) return this.distanceSlice[index + 1];

		const ratio = clamp01((targetTime - this.timestamps[index]) / timeSpan);
		return this.distanceSlice[index] + (this.distanceSlice[index + 1] - this.distanceSlice[index]) * ratio;
	}

	/**
	 * Timestamp-mode elapsed time corresponding to a traveled distance.
	 * @param distance Traveled geodesic distance, in kilometers.
	 * @returns Elapsed time from the first sample, in milliseconds.
	 */
	private getElapsedByDistance(distance: number): number {
		if (distance <= 0) return 0;
		if (distance >= this.distance) return this.playbackDuration;

		for (let i = 0; i < this.distanceSlice.length - 1; i++) {
			const startDistance = this.distanceSlice[i];
			const endDistance = this.distanceSlice[i + 1];
			if (endDistance <= startDistance || distance > endDistance) continue;

			const ratio = (distance - startDistance) / (endDistance - startDistance);
			const elapsed =
				this.timestamps[i] -
				this.timestamps[0] +
				(this.timestamps[i + 1] - this.timestamps[i]) * ratio;

			return Math.max(0, Math.min(this.playbackDuration, elapsed));
		}

		return this.playbackDuration;
	}

	/**
	 * Segment used for track-bearing rotation.
	 * Zero-length vertices are ignored. Exactly at a vertex, the segment that ends there is kept
	 * so the heading does not flip before the marker enters the next segment.
	 * @param distance Traveled geodesic distance, in kilometers.
	 * @returns Index of the segment start, or `-1` when no segment has length.
	 */
	private getDirectionIndexByDistance(distance: number): number {
		const slices = this.distanceSlice;
		let lastValidIndex = -1;

		for (let i = 0; i < slices.length - 1; i++) {
			if (slices[i + 1] - slices[i] <= DIRECTION_EPSILON) continue;

			lastValidIndex = i;
			if (distance <= slices[i + 1] + DIRECTION_EPSILON) return i;
		}

		return lastValidIndex;
	}

	/**
	 * Interpolate yaw across the current segment, taking the short way around 0 degrees.
	 * @returns Interpolated heading in degrees, or `null` when the current yaw is not finite.
	 */
	private getYawByProgress(): number | null {
		const index = this.useTimestamp ? this.getTrackIndexByElapsed(this.playbackElapsed) : this.trackIndex;
		const startYaw = this.yaws[index];
		const endYaw = this.yaws[index + 1];

		if (!Number.isFinite(startYaw)) return null;
		if (index === this.yaws.length - 1 || !Number.isFinite(endYaw)) return startYaw;

		const start = this.useTimestamp ? this.timestamps[index] - this.timestamps[0] : this.distanceSlice[index];
		const end = this.useTimestamp
			? this.timestamps[index + 1] - this.timestamps[0]
			: this.distanceSlice[index + 1];
		const current = this.useTimestamp ? this.playbackElapsed : this.walkedDistance;
		const ratio = end > start ? clamp01((current - start) / (end - start)) : 0;
		const delta = ((((endYaw - startYaw) % 360) + 540) % 360) - 180;

		return startYaw + delta * ratio;
	}

	/**
	 * Update the marker heading.
	 * Yaw mode can rotate while the position is unchanged. Track mode holds its heading until the marker moves.
	 * @param force Recalculate even when the marker has not moved.
	 */
	private updateMarkerRotation(force = false): void {
		if (!this.options.markerRotation || !this.marker) return;

		const yaw = this.options.markerRotationMode === 'yaw' ? this.getYawByProgress() : null;
		if (yaw !== null) {
			this.marker.setRotationAngle(normalizeAngle(yaw + this.options.markerRotationOffset));
			this.lastDirectionDistance = this.walkedDistance;
			return;
		}

		const moved =
			!Number.isFinite(this.lastDirectionDistance) ||
			Math.abs(this.walkedDistance - this.lastDirectionDistance) > 1e-10;

		if (!force && !moved) return;

		const index = this.getDirectionIndexByDistance(this.walkedDistance);
		if (index < 0) return;

		const coordinates = this.track.geometry.coordinates;
		const bearing = projectedBearing(coordinates[index], coordinates[index + 1], this.map);
		this.marker.setRotationAngle(normalizeAngle(bearing + this.options.markerRotationOffset));
		this.lastDirectionDistance = this.walkedDistance;
	}

	/** Start the animation frame loop for the active playback mode. */
	private startAction(): void {
		if (!this.useTimestamp && this.distance === 0) {
			this.walkedDistance = 0;
			this.playAction(true);
			return;
		}

		this.cancelAnimation();

		const frame = (timestamp: number): void => {
			this.animationFrameId = null;
			if (!this.addedToMap || this.isPaused || this.finished) return;

			if (this.useTimestamp) {
				if (this.playbackStartTimestamp === null) this.playbackStartTimestamp = timestamp;

				this.playbackElapsed = Math.min(
					this.playbackDuration,
					this.playbackStartElapsed + (timestamp - this.playbackStartTimestamp) * this.playbackRate,
				);
				this.walkedDistance = this.getDistanceByElapsed(this.playbackElapsed);
			} else {
				// Time only the distance still ahead, so pause, seek, and speed changes do not shorten it.
				if (this.startTimestamp === null) this.startTimestamp = timestamp;

				const remainingDistance = Math.max(0, this.distance - this.walkedDistanceTemp);
				const remainingDuration = (remainingDistance / this.options.speed) * 3600 * 1000;

				this.walkedDistance =
					remainingDuration <= 0
						? this.distance
						: this.walkedDistanceTemp +
						remainingDistance * Math.min(1, (timestamp - this.startTimestamp) / remainingDuration);
			}

			this.playAction();

			if (!this.isPaused && !this.finished) {
				this.animationFrameId = requestAnimationFrame(frame);
			}
		};

		this.animationFrameId = requestAnimationFrame(frame);
	}

	/**
	 * Redraw the marker, both line portions, and the decorator at the current playhead.
	 * @param settingProgress Draw even while paused, as during seek or mount.
	 */
	private playAction(settingProgress = false): void {
		if (this.isPaused && !settingProgress) return;
		if (!this.addedToMap || !this.notPassedLine || !this.passedLine || !this.polylineDecorator) return;

		this.walkedDistance = Math.max(0, Math.min(this.distance, this.walkedDistance));
		this.trackIndex = this.useTimestamp
			? this.getTrackIndexByElapsed(this.playbackElapsed)
			: this.getTrackIndexByDistance(this.walkedDistance);

		const [lng, lat] = turf.along(this.track, this.walkedDistance).geometry.coordinates;
		this.markerPoint = [lat, lng];

		if (this.options.panTo && this.map instanceof L.Map) {
			this.map.panTo(this.markerPoint, { animate: false });
		}

		this.marker?.setLatLng(this.markerPoint);
		this.updateMarkerRotation(settingProgress);

		const notPassedPath = this.slicePath(this.walkedDistance, this.distance);
		const passedPath = this.walkedDistance > 0 ? this.slicePath(0, this.walkedDistance) : [];

		this.notPassedLine.setLatLngs(notPassedPath);
		this.passedLine.setLatLngs(passedPath);
		this.polylineDecorator.setPaths([...passedPath, ...notPassedPath]);

		this.options.progress = this.useTimestamp
			? Math.min(1, this.playbackElapsed / this.playbackDuration)
			: this.distance === 0
				? 1
				: Math.min(1, this.walkedDistance / this.distance);

		this.emitProgress();

		const isCompleted = this.useTimestamp
			? this.playbackElapsed >= this.playbackDuration
			: this.walkedDistance >= this.distance;

		if (!isCompleted) return;

		this.walkedDistance = this.distance;
		this.finishPlayback();
	}

	/**
	 * Change the distance-mode speed in kilometers per hour.
	 * Rapid calls collapse to the latest value after `wait` milliseconds.
	 * @param speed Playback speed in kilometers per hour. Must be finite and greater than zero.
	 * @param wait Milliseconds to wait before applying the speed. Must be finite and at least zero.
	 * @returns Promise that resolves after the speed is applied or superseded.
	 */
	async setSpeed(speed: number, wait = 20): Promise<void> {
		this.assertPositive('speed', speed);
		if (!Number.isFinite(wait) || wait < 0) {
			throw new RangeError('TrackPlayback speed delay must be a non-negative finite number.');
		}

		const token = ++this.speedChangeToken;
		if (wait > 0) {
			await delay(wait);
			if (token !== this.speedChangeToken) return;
		}

		this.applySpeed(speed);
	}

	/**
	 * Change the timestamp-mode rate.
	 * A playing track keeps its current elapsed time and continues at the new rate.
	 * @param rate Timestamp multiplier. `1` is realtime and `2` is double speed.
	 */
	setPlaybackRate(rate: number): void {
		this.assertPositive('playbackRate', rate);

		if (this.useTimestamp && !this.isPaused && !this.finished) {
			this.captureTimestampProgress();
		}

		this.playbackRate = rate;
		this.options.playbackRate = rate;
	}

	/**
	 * Switch between timestamp mode and constant-speed mode without jumping along the track.
	 * @param useTimestamp `true` to follow timestamps, or `false` to follow ground speed.
	 * @returns `false` when timestamp mode was requested but the timestamps are unusable.
	 */
	setPlaybackMode(useTimestamp: boolean): boolean {
		if (useTimestamp === this.useTimestamp) return true;
		if (useTimestamp && !this.timestampsAreValid) return false;

		const wasPlaying = !this.isPaused && !this.finished;
		const wasFinished = this.finished;

		if (wasPlaying) {
			this.captureRunningProgress();
			this.isPaused = true;
			this.cancelAnimation();
		}

		const currentDistance = this.walkedDistance;
		this.useTimestamp = useTimestamp;

		if (useTimestamp) {
			this.playbackElapsed = this.getElapsedByDistance(currentDistance);
			this.playbackStartElapsed = this.playbackElapsed;
			this.playbackStartTimestamp = null;
		} else {
			this.walkedDistanceTemp = currentDistance;
			this.startTimestamp = null;
		}

		this.walkedDistance = currentDistance;
		this.options.useTimestamp = useTimestamp;
		this.options.progress = useTimestamp
			? this.playbackElapsed / this.playbackDuration
			: this.distance > 0
				? currentDistance / this.distance
				: 0;
		this.finished = wasFinished;
		this.lastDirectionDistance = Number.NaN;

		if (!wasFinished) this.playAction(true);
		if (wasPlaying && !this.finished) this.start();

		return true;
	}

	/**
	 * Seek to a progress value from 0 to 1.
	 * Seeking while paused redraws immediately. Seeking while playing is picked up by the active frame.
	 * @param progress Progress from `0` through `1`.
	 */
	setProgress(progress: number): void {
		this.assertUnitInterval('progress', progress);
		if (!this.addedToMap) return;

		if (this.options.progress === progress && (progress === 0 || progress === 1)) return;

		this.options.progress = progress;

		if (this.useTimestamp) {
			this.playbackElapsed = this.playbackDuration * progress;
			this.playbackStartElapsed = this.playbackElapsed;
			this.playbackStartTimestamp = null;
			this.walkedDistance = this.getDistanceByElapsed(this.playbackElapsed);
		} else {
			this.walkedDistance = this.distance * progress;
			this.walkedDistanceTemp = this.walkedDistance;
			this.startTimestamp = null;
		}

		// A seek must not inherit the heading calculated for the previous position.
		this.lastDirectionDistance = Number.NaN;

		if (this.isPaused) {
			this.finished = progress === 1;
			this.playAction(true);
			return;
		}

		this.finished = false;
		this.armPlaybackClock();
	}

	/**
	 * Register a playback listener. Other event names use the Leaflet layer event system.
	 * @param eventName Lifecycle event name.
	 * @param callback Listener called with no arguments.
	 * @returns This player.
	 */
	on(eventName: 'start' | 'pause' | 'finished', callback: TrackPlaybackLifecycleHandler): this;
	/**
	 * Register a progress listener.
	 * @param eventName The `'progress'` event.
	 * @param callback Listener receiving progress, position, and track index.
	 * @returns This player.
	 */
	on(eventName: 'progress', callback: TrackPlaybackProgressHandler): this;
	/**
	 * Register a Leaflet layer event listener.
	 * @param type Leaflet event name.
	 * @param callback Leaflet event listener.
	 * @param context Value used as `this` when the listener is called.
	 * @returns This player.
	 */
	on(type: string, callback: (...args: never[]) => void, context?: unknown): this;
	/**
	 * Register several Leaflet event listeners.
	 * @param eventMap Event names mapped to listeners.
	 * @returns This player.
	 */
	on(eventMap: L.LeafletEventHandlerFnMap): this;
	on(
		eventName: string | L.LeafletEventHandlerFnMap,
		callback?: TrackPlaybackLifecycleHandler | TrackPlaybackProgressHandler | ((...args: never[]) => void),
		context?: unknown,
	): this {
		if (typeof eventName !== 'string') return super.on(eventName);
		if (!callback) return this;

		if (eventName === 'progress') {
			this.listeners.progress.push(callback as TrackPlaybackProgressHandler);
			return this;
		}

		if (eventName === 'start' || eventName === 'pause' || eventName === 'finished') {
			this.listeners[eventName].push(callback as TrackPlaybackLifecycleHandler);
			return this;
		}

		return super.on(eventName, callback as L.LeafletEventHandlerFn, context);
	}

	/**
	 * Remove a lifecycle listener, or all listeners for that event when `callback` is omitted.
	 * @param eventName Lifecycle event name.
	 * @param callback Listener previously passed to `on`.
	 * @returns This player.
	 */
	off(eventName: 'start' | 'pause' | 'finished', callback?: TrackPlaybackLifecycleHandler): this;
	/**
	 * Remove a progress listener, or all progress listeners when `callback` is omitted.
	 * @param eventName The `'progress'` event.
	 * @param callback Listener previously passed to `on`.
	 * @returns This player.
	 */
	off(eventName: 'progress', callback?: TrackPlaybackProgressHandler): this;
	/**
	 * Remove a Leaflet layer event listener.
	 * @param type Leaflet event name.
	 * @param callback Listener to remove. All listeners for the event are removed when omitted.
	 * @param context Context that was supplied when the listener was registered.
	 * @returns This player.
	 */
	off(type: string, callback?: (...args: never[]) => void, context?: unknown): this;
	/**
	 * Remove several Leaflet event listeners.
	 * @param eventMap Event names mapped to the listeners to remove.
	 * @returns This player.
	 */
	off(eventMap: L.LeafletEventHandlerFnMap): this;
	/**
	 * Remove every playback listener and every Leaflet listener.
	 * @returns This player.
	 */
	off(): this;
	off(
		eventName?: string | L.LeafletEventHandlerFnMap,
		callback?: TrackPlaybackLifecycleHandler | TrackPlaybackProgressHandler | ((...args: never[]) => void),
		context?: unknown,
	): this {
		if (eventName === undefined) {
			this.listeners = { start: [], pause: [], finished: [], progress: [] };
			return super.off();
		}

		if (typeof eventName !== 'string') return super.off(eventName);

		if (eventName === 'progress') {
			this.listeners.progress = callback
				? this.listeners.progress.filter((listener) => listener !== callback)
				: [];
			return this;
		}

		if (eventName === 'start' || eventName === 'pause' || eventName === 'finished') {
			this.listeners[eventName] = callback
				? this.listeners[eventName].filter((listener) => listener !== callback)
				: [];
			return this;
		}

		return super.off(eventName, callback as L.LeafletEventHandlerFn | undefined, context);
	}

	/**
	 * Create the marker, both polylines, and the decorator on the host.
	 * @param target Map or layer group that receives the child layers.
	 */
	private mount(target: L.Map | L.LayerGroup): void {
		if (this.addedToMap) return;

		this.map = target;
		this.addedToMap = true;

		const coordinates = this.track.geometry.coordinates;
		const start = coordinates[0];

		if (this.options.markerIcon) {
			this.marker = L.marker([start[1], start[0]], {
				icon: this.options.markerIcon,
			}).addTo(target);

			if (this.options.markerRotation) {
				this.marker.setRotationOrigin(this.options.markerRotationOrigin);
				this.updateMarkerRotation(true);
			}
		}

		const path = toLatLngPath(coordinates);

		this.notPassedLine = L.polyline(path, {
			weight: this.options.weight,
			color: this.options.notPassedLineColor,
		}).addTo(target);

		this.passedLine = L.polyline([], {
			weight: this.options.weight,
			color: this.options.passedLineColor,
		}).addTo(target);

		this.polylineDecorator = L.polylineDecorator(path, this.options.polylineDecoratorOptions).addTo(
			target,
		) as TrackPlaybackPolylineDecorator;

		if (this.initProgress !== undefined && this.initProgress > 0) {
			// `setProgress` returns early when the stored value already matches, so clear it first.
			const initialProgress = this.initProgress;
			this.options.progress = 0;
			this.setProgress(initialProgress);
		} else {
			this.walkedDistance = 0;
			this.playbackElapsed = 0;
			this.playbackStartElapsed = 0;
			this.playAction(true);
		}
	}

	/** Remove the child layers, cancel playback, and restore the initial progress. */
	private unmount(): void {
		if (!this.addedToMap) return;

		this.cancelAnimation();
		this.speedChangeToken++;
		this.addedToMap = false;

		this.polylineDecorator?.remove();
		this.notPassedLine?.remove();
		this.passedLine?.remove();
		this.marker?.remove();

		this.polylineDecorator = null;
		this.notPassedLine = null;
		this.passedLine = null;
		this.marker = null;
		this.map = null;

		this.finished = false;
		this.isPaused = true;
		this.resetPlaybackClock();
		this.options.progress = this.initProgress ?? 0;
	}

	/** Move both playback clocks back to the start without redrawing. */
	private resetPlaybackClock(): void {
		this.startTimestamp = null;
		this.walkedDistanceTemp = 0;
		this.walkedDistance = 0;
		this.trackIndex = 0;
		this.playbackElapsed = 0;
		this.playbackStartElapsed = 0;
		this.playbackStartTimestamp = null;
		this.lastDirectionDistance = Number.NaN;
	}

	/** Restart the active mode's timing segment without moving the playhead. */
	private armPlaybackClock(): void {
		if (this.useTimestamp) {
			this.playbackStartElapsed = this.playbackElapsed;
			this.playbackStartTimestamp = null;
			return;
		}

		this.walkedDistanceTemp = this.walkedDistance;
		this.startTimestamp = null;
	}

	/**
	 * Include time elapsed since the last animation frame in the stored playhead.
	 * @param now Current monotonic timestamp, in milliseconds.
	 */
	private captureRunningProgress(now = performance.now()): void {
		if (this.useTimestamp) {
			this.captureTimestampProgress(now);
			return;
		}

		this.captureDistanceProgress(now);
	}

	/**
	 * Store timestamp-mode time elapsed up to `now`.
	 * @param now Current monotonic timestamp, in milliseconds.
	 */
	private captureTimestampProgress(now = performance.now()): void {
		if (this.playbackStartTimestamp !== null) {
			this.playbackElapsed = Math.min(
				this.playbackDuration,
				this.playbackStartElapsed + (now - this.playbackStartTimestamp) * this.playbackRate,
			);
		}

		this.playbackStartElapsed = this.playbackElapsed;
		this.playbackStartTimestamp = null;
		this.walkedDistance = this.getDistanceByElapsed(this.playbackElapsed);
	}

	/**
	 * Store distance-mode travel completed up to `now`.
	 * @param now Current monotonic timestamp, in milliseconds.
	 */
	private captureDistanceProgress(now = performance.now()): void {
		if (this.startTimestamp !== null) {
			const remainingDistance = Math.max(0, this.distance - this.walkedDistanceTemp);
			const remainingDuration = (remainingDistance / this.options.speed) * 3600 * 1000;

			this.walkedDistance =
				remainingDuration > 0
					? this.walkedDistanceTemp +
					remainingDistance * Math.min(1, (now - this.startTimestamp) / remainingDuration)
					: this.distance;
		}

		this.walkedDistanceTemp = this.walkedDistance;
		this.startTimestamp = null;
	}

	/** Cancel the pending animation frame when one is scheduled. */
	private cancelAnimation(): void {
		if (this.animationFrameId === null) return;

		cancelAnimationFrame(this.animationFrameId);
		this.animationFrameId = null;
	}

	/**
	 * Whether the timestamp series can drive playback.
	 * @returns `true` when every timestamp is finite, ordered, and the duration is positive.
	 */
	private computeTimestampsAreValid(): boolean {
		if (!this.timestamps.every(Number.isFinite)) return false;
		if (!Number.isFinite(this.playbackDuration) || this.playbackDuration <= 0) return false;

		for (let i = 1; i < this.timestamps.length; i++) {
			if (this.timestamps[i] < this.timestamps[i - 1]) return false;
		}

		return true;
	}

	/**
	 * Slice the track between two distances.
	 * @param start Start distance, in kilometers.
	 * @param stop End distance, in kilometers.
	 * @returns Leaflet positions, or an empty path when `stop` is not after `start`.
	 */
	private slicePath(start: number, stop: number): L.LatLngTuple[] {
		if (stop <= start) return [];

		return toLatLngPath(turf.lineSliceAlong(this.track, start, stop).geometry.coordinates);
	}

	/** Mark playback finished, stop the animation, and emit `finished`. */
	private finishPlayback(): void {
		this.finished = true;
		this.cancelAnimation();
		// Track mode keeps the last non-zero segment. Yaw mode settles on the final sample.
		this.updateMarkerRotation(true);
		this.emitLifecycle('finished');
	}

	/**
	 * Store a new distance-mode speed and retime the active segment when playing.
	 * @param speed Playback speed in kilometers per hour.
	 */
	private applySpeed(speed: number): void {
		this.options.speed = speed;

		if (!this.useTimestamp && !this.isPaused && !this.finished) {
			this.captureDistanceProgress();
			return;
		}

		this.walkedDistanceTemp = this.walkedDistance;
		this.startTimestamp = null;
	}

	/**
	 * Call every listener registered for a lifecycle event.
	 * @param eventName `start`, `pause`, or `finished`.
	 */
	private emitLifecycle(eventName: 'start' | 'pause' | 'finished'): void {
		for (const listener of [...this.listeners[eventName]]) listener();
	}

	/** Call every progress listener with the current progress, position, and track index. */
	private emitProgress(): void {
		const position = L.latLng(this.markerPoint[0], this.markerPoint[1]);
		for (const listener of [...this.listeners.progress]) {
			listener(this.options.progress, position, this.trackIndex);
		}
	}

	/**
	 * Reject a speed or playback rate that is not finite and positive.
	 * @param label Option name used in the error message.
	 * @param value Value to validate.
	 * @returns The validated value.
	 */
	private assertPositive(label: 'speed' | 'playbackRate', value: number): number {
		if (!Number.isFinite(value) || value <= 0) {
			throw new RangeError(`TrackPlayback ${label} must be a positive finite number.`);
		}

		return value;
	}

	/**
	 * Reject a progress value outside `0` through `1`.
	 * @param label Option name used in the error message.
	 * @param value Value to validate.
	 */
	private assertUnitInterval(label: 'progress', value: number): void {
		if (!Number.isFinite(value) || value < 0 || value > 1) {
			throw new RangeError(`TrackPlayback ${label} must be between 0 and 1.`);
		}
	}
}


