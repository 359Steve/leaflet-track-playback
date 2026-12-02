# leaflet-track-playback

[中文文档](README.zh-CN.md)

A Leaflet layer that plays a geographic track. It keeps separate distance and timestamp clocks, interpolates a playhead along the track, and redraws the traveled line, the remaining line, an arrow decorator, and an optional rotating marker on every animation frame.

## Install

```bash
npm install leaflet @turf/turf leaflet-polylinedecorator leaflet-track-playback
```

`leaflet`, `@turf/turf`, and `leaflet-polylinedecorator` are peer dependencies and are not bundled. Marker rotation also needs [`leaflet-rotatedmarker`](https://github.com/bbecquet/Leaflet.RotatedMarker), which adds `setRotationAngle` and `setRotationOrigin` to `L.Marker`.

```html
<link rel="stylesheet" href="https://unpkg.com/leaflet/dist/leaflet.css" />
<script src="https://unpkg.com/leaflet-rotatedmarker/leaflet.rotatedMarker.js"></script>
```

```ts
import L from 'leaflet';
import 'leaflet-rotatedmarker';
import {
    TrackPlayback,
    type TrackPlaybackOptions,
    type TrackPlaybackProgressHandler,
    type UAVTrajectoryPoint,
} from 'leaflet-track-playback';
```

The package also exports `TrackPlaybackEventName`, `TrackPlaybackLifecycleHandler`, `TrackPlaybackEventHandler`, `TrackPlaybackPosition`, `TrackPlaybackPolylineDecorator`, `TrackPlaybackPolylineDecoratorOptions`, and `TrackPlaybackPolylineDecoratorPattern`.

## Quick start

```ts
const map = L.map('map').setView([31.23, 121.47], 13);
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png').addTo(map);

const track: UAVTrajectoryPoint[] = [
    point(0, 31.2304, 121.4737, 90),
    point(12, 31.235, 121.49, 45),
    point(30, 31.242, 121.51, 0),
];

const player = new TrackPlayback(track, {
    speed: 800,
    markerIcon: L.icon({
        iconUrl: 'uav.png',
        iconSize: [32, 32],
        iconAnchor: [16, 16],
    }),
    markerRotationMode: 'yaw',
}).addTo(map);

player.on('progress', (progress, position, index) => {
    console.log(progress, position.lat, position.lng, index);
});

player.start();

function point(seconds: number, lat: number, lon: number, yaw: number): UAVTrajectoryPoint {
    return {
        Timestamp: 1_700_000_000 + seconds,
        FlightMode: 'GPS',
        Lat: lat,
        Lon: lon,
        Alt: 100,
        Pitch: 0,
        Yaw: yaw,
        Roll: 0,
        Vx: 0,
        Vy: 0,
        Vz: 0,
        BatteryRemain: 100,
    };
}
```

Construction validates and prepares the track, but draws nothing. Nothing is drawn until `addTo` or `map.addLayer`, and nothing moves until `start()`. A new player is paused.

## What the layer draws

Mounting adds four child layers, in this order:

1. `marker`, only when `markerIcon` is set. It starts at the first track point.
2. `notPassedLine`, the complete track in `notPassedLineColor`.
3. `passedLine`, an empty polyline in `passedLineColor`.
4. `polylineDecorator`, arrow symbols along the complete track.

Every redraw slices the track at the current distance with Turf:

- `passedLine` receives the slice from the start to the playhead. It is empty at distance zero.
- `notPassedLine` receives the slice from the playhead to the end. It is empty when the end is reached.
- `polylineDecorator.setPaths` receives both slices joined together, so arrows follow the whole visible track.
- `marker` moves to the interpolated coordinate. With `panTo: true` on an actual `L.Map`, the map recenters on it with animation disabled.

The geometry is two-dimensional. `Alt` is accepted but does not affect position, length, or duration. Length and slicing use Turf's geodesic distance in kilometers, not screen pixels or planar degrees.

There is no method for replacing the track or changing colors, width, icon, or decorator patterns after construction. Those values are copied into the Leaflet layers on mount. Change them afterward through `passedLine`, `notPassedLine`, `marker`, or `polylineDecorator`.

## Playback model

The player stores two related playhead values:

- traveled geodesic distance, in kilometers;
- timestamp elapsed time, in milliseconds from the first sample.

The active mode decides which value drives the other.

### Distance mode

This is the default (`useTimestamp: false`). `progress` is traveled distance divided by total length. The marker moves at `speed` kilometers per hour regardless of timestamp spacing.

Only the distance still ahead is timed:

```text
remainingMilliseconds = (remainingKilometers / speed) * 3600000
```

At the default 600 km/h, 10 km takes 60 seconds. Pausing, seeking, or changing speed starts a new timing segment from the current distance, so time already spent never reduces the remaining playback time. A zero-length track, including one whose points all share a coordinate, finishes on its first update: progress becomes `1` and `finished` is emitted.

### Timestamp mode

Set `useTimestamp: true`. `progress` is elapsed playback time divided by timestamp duration. Wall-clock time is multiplied by `playbackRate`:

```text
elapsed = elapsedAtSegmentStart + (frameTime - segmentStart) * playbackRate
```

A 30-second track at rate `2` finishes in about 15 seconds. Position is not constant-speed: each point pair is interpolated by the fraction of time between its timestamps, then converted to the corresponding fraction of that pair's distance. The marker can hover, jump, or move slowly over a short segment when the samples do.

`Timestamp` is Unix time in seconds and is stored internally as milliseconds. Values must be finite and non-decreasing, and the first and last values must differ. Equal timestamps are allowed; playback uses the later point rather than interpolating backward. A decreasing timestamp or zero duration makes the series unusable. Requesting timestamp mode in the constructor then throws `RangeError`. Distance mode can still use that track, but a later `setPlaybackMode(true)` returns `false` and changes nothing.

Switching modes preserves the geographic position, not the numeric progress. Halfway along the line can be 10% of the timestamp duration when most time is spent near the end. After the switch, `options.progress` is recalculated for the new mode and a `progress` event reports it.

## Lifecycle

```ts
const player = new TrackPlayback(track, options);
player.addTo(map);    // or map.addLayer(player), or group.addLayer(player)
player.start();
player.pause();
player.remove();       // or map.removeLayer(player)
player.addTo(map);     // mounts again at the original progress option
```

`addTo` uses Leaflet's normal layer path when the target is already on a map. A layer group that is not yet mounted does not receive `onAdd`, so the player mounts its children directly. Calling either add method again while mounted does nothing.

Mounting at progress `0` draws the first point and emits `progress`. A progress greater than `0` seeks there while paused. Progress `1` also emits `finished` even though `start()` has not been called.

`remove()` cancels the animation frame and invalidates a speed change that is still waiting. It removes the decorator, both polylines, and the marker, then sets `isPaused` to `true`, `finished` to `false`, and restores `options.progress` to the constructor value or `0`. Speed, playback rate, colors, listeners, and track data remain, so the same instance can be mounted again.

`panTo` recenters only when the host is an `L.Map`. It does not move a map merely because the player is nested in a layer group.

<!-- API -->

## API

### `new TrackPlayback(track, options?)`

Requires at least two points. Every `Lat` and `Lon` must be finite, or the constructor throws `RangeError`. `speed` and `playbackRate` must be finite and greater than zero. `progress` must be from 0 through 1. Options are merged with the defaults below. The constructor does not start playback or touch the map.

### `addTo(target)`, `onAdd(map)`, and `onRemove()`

`addTo` accepts an `L.Map` or `L.LayerGroup` and returns the player. `onAdd` and `onRemove` are the Leaflet hooks behind `addLayer` and `removeLayer`; application code normally does not call them.

### `start()`

It returns immediately when the player is not mounted or is already playing. At progress exactly `0` or `1`, including after completion, it rewinds, draws the first point, and then starts. A paused position between the ends resumes there.

Resuming restarts the timing segment without moving the playhead. A replay emits `progress` for the reset position and then `start`. A resume emits only `start`; the next animation frame emits the next `progress`.

### `pause()`

It returns immediately when already paused or finished. Otherwise it accounts for wall-clock time since the current animation segment started, stops the loop, redraws that exact position, and emits `pause`. The order is `progress`, then `pause`, so the marker cannot remain one frame behind the stored progress.

### `setProgress(progress)`

Seeks to a value from 0 through 1. Any other value throws `RangeError`. Before the layer is mounted, the call does nothing.

Timestamp mode treats the value as a fraction of duration and derives distance from the timestamps. Distance mode treats it as a fraction of length. Seeking clears the remembered heading, so rotation is calculated for the destination segment rather than retained from the previous position.

While paused, the destination is drawn immediately. Seeking to `1` sets `finished` and emits `finished` after `progress`. Seeking below `1` clears `finished`. Repeating the current endpoint (`0` when it is already `0`, or `1` when it is already `1`) is ignored. Repeating an intermediate value is applied.

While playing, the call does not draw immediately and does not create another animation loop. It restarts the timing segment, clears `finished`, and the existing frame loop renders the destination on its next frame.

### `setSpeed(speed, wait = 20)`

Changes distance-mode speed in kilometers per hour and returns a promise. `speed` must be finite and positive. `wait` must be finite and zero or greater; otherwise it throws. The default wait collapses rapid calls, such as slider input, to the latest speed. Pass `0` to apply it immediately.

If another `setSpeed` or `remove()` occurs during the wait, the older promise resolves without applying its speed. While distance mode is actively playing, the current position is captured first and the remaining distance is timed at the new speed. In timestamp mode, or while paused, the speed is stored for the next distance-mode run.

### `setPlaybackRate(rate)`

Changes the timestamp multiplier. `1` is realtime and `2` is double speed. The rate must be finite and positive. While timestamp mode is playing, elapsed time is captured at the old rate and the next frame continues from that time at the new rate. While paused or in distance mode, the value is stored until timestamp playback starts or resumes.

### `setPlaybackMode(useTimestamp)`

Returns `true` when the requested mode is already active. Returns `false`, without any change, when timestamp mode is requested but the timestamps are unusable.

The geographic playhead stays where it is. The current distance is converted to timestamp elapsed time, or timestamp playback is converted to a distance baseline. The numeric progress can jump because the modes measure different quantities. The heading cache is cleared and, unless playback has finished, the layer redraws.

If playback was running, it is stopped internally without a `pause` event, the mode changes, and `start()` emits `start`. Finished playback stays finished and is not restarted.

### `remove()`

Removes the visual layers and resets playback as described under Lifecycle. It emits neither `pause` nor `finished`.

### `on` and `off`

The player handles its own playback events. Every other event name, including a Leaflet event map, is forwarded to `L.Layer`.

```ts
player.on('start', () => {});
player.on('pause', () => {});
player.on('finished', () => {});
player.on('progress', (progress, position, trackIndex) => {});

player.off('progress', onProgress); // remove one listener
player.off('progress');             // remove all progress listeners
player.off();                       // remove playback and Leaflet listeners
```

Listeners are matched by function reference. Registering the same function twice requires removing it twice. `on` without a callback does nothing. Each event copies its listener list before calling it, so a listener may remove itself or register another listener without changing the current dispatch.

`start`, `pause`, and `finished` pass no arguments. `progress` passes:

| Argument | Meaning |
| --- | --- |
| `progress` | `0` through `1`, using the active mode's definition. |
| `position` | `L.LatLng` interpolated at the playhead. |
| `trackIndex` | Last source vertex at or before the playhead. |

`progress` is emitted on every animation frame and on every explicit redraw: initial mount, pause, a paused seek, and a mode switch. Natural completion emits `progress` with value `1`, followed by `finished`. These events do not go through Leaflet's event system.

`trackIndex` follows timestamps in timestamp mode and cumulative distance in distance mode. It is the last vertex at the exact end. It is not the nearest-vertex heuristic, and it is not the segment index used for track-bearing rotation.

<!-- OPTIONS -->

## Options

| Option | Default | Restrictions and behavior |
| --- | --- | --- |
| `speed` | `600` | Kilometers per hour. Finite and greater than zero. Used only while distance mode runs. |
| `weight` | `8` | Pixel width of both polylines, read when the layer is mounted. |
| `markerIcon` | none | `L.Icon` or `L.DivIcon`. Without it there is no marker and no rotation. |
| `polylineDecoratorOptions` | see below | Passed to `L.polylineDecorator`. |
| `passedLineColor` | `#0000ff` | Played portion. |
| `notPassedLineColor` | `#ff0000` | Remaining portion. |
| `panTo` | `true` | Calls `map.panTo(position, { animate: false })` for an `L.Map` on every redraw. |
| `markerRotation` | `true` | No heading updates occur when `false`. |
| `markerRotationMode` | `'track'` | `'track'` or `'yaw'`. |
| `markerRotationOrigin` | `'center'` | Passed once to `setRotationOrigin` on mount. |
| `markerRotationOffset` | `0` | Degrees added before the heading is wrapped. |
| `progress` | `0` | Initial seek after mount, from 0 through 1. Also restored by `remove()`. |
| `useTimestamp` | `false` | Selects the clock. `true` requires a usable timestamp series. |
| `playbackRate` | `1` | Finite and greater than zero. |

`L.LayerOptions` is accepted because the player extends `L.Layer`, but the visible track consists of separate child layers. The resolved options, including defaults, are exposed on `player.options`. `progress` and `useTimestamp` there are updated as playback runs. Read them as state; use the playback methods to change them.

### Default arrows

```ts
{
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
}
```

`offset`, `repeat`, and `endOffset` accept a pixel number or a percentage such as `'10%'`. Any symbol pattern supported by the decorator can be supplied.

### Rotation

Both modes produce degrees clockwise from north, add `markerRotationOffset`, and wrap the result into `[0, 360)`.

`'track'` uses the segment containing the playhead. The bearing comes from the map CRS through `latLngToPoint` at zoom 0, so the icon matches the rendered polyline instead of a great-circle bearing. Without a map host, the calculation uses `L.CRS.EPSG3857`. Segments shorter than `1e-12` km are ignored. Exactly at a vertex, the segment ending there is retained; the heading changes only after the next segment begins. Movement of no more than `1e-10` km leaves the heading unchanged. A seek or mode switch forces a new calculation.

`'yaw'` interpolates `Yaw` across the current segment. Timestamp mode uses time as the interpolation fraction, while distance mode uses distance. The turn always takes the shorter arc: 350 degrees to 10 degrees turns 20 degrees forward, not 340 degrees backward. At the final point, or when the next yaw is not finite, the current yaw is used. If the current yaw is itself not finite, yaw mode falls back to the track bearing. A valid yaw is applied even when the position did not move, so hovering samples can rotate.

Use `markerRotationOffset: -90` when the artwork points east rather than north. Rotation requires both `markerIcon` and leaflet-rotatedmarker.

## Track point

```ts
interface UAVTrajectoryPoint {
    Timestamp: number;      // Unix seconds
    FlightMode: string;
    Lat: number;            // degrees, required and finite
    Lon: number;            // degrees, required and finite
    Alt: number;            // meters; not used for placement
    Pitch: number;          // degrees; not used
    Yaw: number;            // degrees clockwise from north
    Roll: number;           // degrees; not used
    Vx: number;             // meters per second; not used
    Vy: number;
    Vz: number;
    BatteryRemain: number;  // percent; not used
}
```

Only `Lat`, `Lon`, `Timestamp`, and `Yaw` affect playback. The other fields let an existing flight record be passed through without reshaping it. Constructor coordinates are latitude and longitude; Leaflet's `[lat, lng]` order is used only by the rendered layers.

## Public state

| Field | Value |
| --- | --- |
| `options.progress` | Current mode's progress, from 0 through 1. |
| `options.speed` | Latest requested distance-mode speed. |
| `options.playbackRate` | Latest requested timestamp multiplier. |
| `options.useTimestamp` | `true` while timestamp mode is active. |
| `isPaused` | `true` before `start()` and after `pause()` or removal. |
| `finished` | `true` after reaching the end, until replay, seeking away, or removal. |
| `addedToMap` | `true` while child layers exist, even if the host is only a layer group. |
| `map` | Current `L.Map` or `L.LayerGroup`; `null` after removal. |
| `marker` | Moving marker, or `null` when no icon was supplied or the player is unmounted. |
| `passedLine` | Polyline before the playhead. |
| `notPassedLine` | Polyline after the playhead. |
| `polylineDecorator` | Decorator layer, including `setPaths`. |

Total length, cumulative distances, elapsed milliseconds, and the animation-frame id are internal and cannot be read. While a frame is pending, the public fields describe the latest rendered frame. `pause()`, `setSpeed()`, `setPlaybackRate()`, and `setPlaybackMode()` capture time since that frame before acting.

## Edge behavior

- Fewer than two points, a non-finite coordinate, or an invalid speed, rate, progress, or speed delay throws `RangeError`.
- Timestamp mode with a non-finite, decreasing, or zero-duration series throws during construction. The same series can still play in distance mode.
- Duplicate coordinates create a zero-length segment. Distance playback passes it immediately and track rotation skips it. Yaw can still change there when the timestamps differ.
- Duplicate timestamps place the playhead at the later sample for that time.
- Repeated `start()` or `pause()` calls are safe. A call that does not apply emits no event.
- `setProgress` while playing emits nothing until the next frame. Paused `setProgress(1)` emits `progress` and then `finished`.
- `setPlaybackMode` emits no `pause` for its internal stop. It can emit `progress` and then `start`.
- `remove()` during a delayed `setSpeed` cancels that speed change.
- `panTo: true` recenters on every rendered frame and can fight with a user dragging the map. Use `false` for manual camera control.
- Every frame slices the track with Turf. Simplify very large tracks if rendering becomes expensive.
- The track and its initial styles are fixed at construction. Create another player to play another track.

## License

MIT


## Build

```bash
npm install
npm run build
```

Vite writes ESM, CommonJS, and UMD bundles to `dist`, plus a single `dist/index.d.ts`. `npm publish` runs the build first. Peer dependencies stay external.

```bash
npm publish
```


