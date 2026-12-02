# leaflet-track-playback

[English](README.md)

用于播放地理轨迹的 Leaflet 图层。它同时维护距离时钟和时间戳时钟，沿轨迹插值播放位置，并在每一帧重绘已播放线段、未播放线段、箭头装饰和可选的旋转标记。

## 安装

```bash
npm install leaflet @turf/turf leaflet-polylinedecorator leaflet-track-playback
```

`leaflet`、`@turf/turf` 和 `leaflet-polylinedecorator` 都是对等依赖，不会被打进包内。标记旋转还需要 [`leaflet-rotatedmarker`](https://github.com/bbecquet/Leaflet.RotatedMarker)，它为 `L.Marker` 增加 `setRotationAngle` 和 `setRotationOrigin`。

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

同时导出 `TrackPlaybackEventName`、`TrackPlaybackLifecycleHandler`、`TrackPlaybackEventHandler`、`TrackPlaybackPosition`、`TrackPlaybackPolylineDecorator`、`TrackPlaybackPolylineDecoratorOptions` 和 `TrackPlaybackPolylineDecoratorPattern`。

## 快速开始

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

构造函数只校验并准备轨迹，不会绘制。调用 `addTo` 或 `map.addLayer` 后才创建图层，调用 `start()` 后才开始移动。新实例默认处于暂停状态。

## 图层内容

挂载时按以下顺序添加子图层：

1. `marker`：仅在设置了 `markerIcon` 时创建，初始位于第一个轨迹点。
2. `notPassedLine`：使用 `notPassedLineColor` 绘制完整轨迹。
3. `passedLine`：使用 `passedLineColor` 创建的空折线。
4. `polylineDecorator`：沿完整轨迹分布的箭头。

每次重绘都使用 Turf 在当前距离处切分轨迹：

- `passedLine` 显示起点到播放位置的部分，距离为 0 时为空。
- `notPassedLine` 显示播放位置到终点的部分，到达终点时为空。
- `polylineDecorator.setPaths` 接收两段拼接后的路径，箭头因此覆盖整条可见轨迹。
- `marker` 移动到插值坐标。`panTo: true` 且宿主是 `L.Map` 时，地图会以关闭动画的方式重新居中。

几何计算是二维的。`Alt` 会被接收，但不影响位置、长度或时长。长度和切分使用 Turf 的千米测地距离，不使用屏幕像素或平面角度。

构造后没有接口可替换轨迹，也不能通过播放器修改颜色、线宽、图标或箭头配置。这些值在挂载时复制到 Leaflet 图层。之后应直接操作 `passedLine`、`notPassedLine`、`marker` 或 `polylineDecorator`。

## 播放模型

播放器保存两个关联的播放位置：

- 已行走的测地距离，单位千米；
- 相对第一个样本的时间戳进度，单位毫秒。

当前模式决定哪个值驱动另一个值。

### 距离模式

默认模式是 `useTimestamp: false`。`progress` 等于已走距离除以轨迹总长。标记按 `speed` 千米/小时移动，与时间戳间隔无关。

计时只覆盖尚未走过的距离：

```text
剩余毫秒 = (剩余千米 / speed) * 3600000
```

默认 600 千米/小时时，10 千米需要 60 秒。暂停、跳转或改变速度都会从当前距离开始新的计时段，因此已经消耗的时间不会缩短剩余播放时间。零长度轨迹（包括所有点坐标相同）会在第一次更新时完成：进度变为 `1`，并触发 `finished`。

### 时间戳模式

设置 `useTimestamp: true`。`progress` 等于已播放时间除以时间戳总时长。真实经过时间会乘以 `playbackRate`：

```text
已播放时间 = 计时段起点时间 + (当前帧时间 - 计时段起点) * playbackRate
```

30 秒的轨迹在倍率 `2` 下约 15 秒播放完。位置不是匀速移动：每两个点按其时间戳间隔的比例插值，再换算成该段距离的对应比例。样本停留或跳变时，标记也会停留、跳变或在短距离上缓慢移动。

`Timestamp` 是 Unix 秒，内部转换为毫秒。数值必须有限、不能倒序，而且首尾不能相同。允许重复时间戳；播放会使用较晚的点，而不是向后插值。时间戳递减或总时长为 0 会使序列不可用。构造时请求时间戳模式会抛出 `RangeError`。这样的轨迹仍可使用距离模式，但之后调用 `setPlaybackMode(true)` 会返回 `false` 且不做改变。

切换模式保留的是地理位置，不是同一个进度数字。线段中点可能只对应时间戳总时长的 10%，因为大部分时间可能花在终点附近。切换后会按新模式重新计算 `options.progress`，并由此触发一次 `progress`。

## 生命周期

```ts
const player = new TrackPlayback(track, options);
player.addTo(map);    // 或 map.addLayer(player)、group.addLayer(player)
player.start();
player.pause();
player.remove();       // 或 map.removeLayer(player)
player.addTo(map);     // 按构造时的 progress 重新挂载
```

目标已经位于地图上时，`addTo` 走 Leaflet 的正常图层流程。尚未挂载的图层组不会触发 `onAdd`，播放器会直接创建子图层。已挂载时再次调用添加方法不会重复创建。

进度为 `0` 时，挂载会绘制第一个点并触发 `progress`。进度大于 `0` 时，会在暂停状态下跳到该位置。进度为 `1` 时，即使尚未调用 `start()` 也会触发 `finished`。

`remove()` 会取消动画帧，并使仍在等待的速度变更失效。它移除装饰器、两条折线和标记，然后将 `isPaused` 设为 `true`、`finished` 设为 `false`，并把 `options.progress` 恢复为构造时的值或 `0`。速度、播放倍率、颜色、监听器和轨迹数据保留，因此同一实例可以再次挂载。

只有宿主是 `L.Map` 时，`panTo` 才会移动视图。播放器只是位于图层组中时，不会因此移动地图。

<!-- API -->

## API

### `new TrackPlayback(track, options?)`

至少需要两个点。任一 `Lat` 或 `Lon` 不是有限数值时抛出 `RangeError`。`speed` 和 `playbackRate` 必须是大于 0 的有限数值，`progress` 必须位于 0 到 1。配置项会与下方默认值合并。构造函数不会开始播放，也不会操作地图。

### `addTo(target)`、`onAdd(map)` 和 `onRemove()`

`addTo` 接受 `L.Map` 或 `L.LayerGroup`，并返回播放器。`onAdd` 和 `onRemove` 是 `addLayer`、`removeLayer` 使用的 Leaflet 钩子，应用代码通常不直接调用。

### `start()`

播放器未挂载或已经在播放时，调用会直接返回。进度恰好为 `0` 或 `1`（包括播放完成后）时，会先回到第一个点并绘制，然后开始播放。暂停在中间位置时，从该位置继续。

继续播放只重启计时段，不移动播放位置。从头播放时先触发重置位置的 `progress`，再触发 `start`。继续播放只触发 `start`，下一次动画帧再触发后续的 `progress`。

### `pause()`

已经暂停或已经完成时直接返回。否则先计入当前动画段开始后经过的真实时间，再停止循环、绘制该精确位置，并触发 `pause`。顺序是 `progress`、`pause`，因此标记不会停在比实际进度早一帧的位置。

### `setProgress(progress)`

跳转到 0 到 1 的进度。其他数值抛出 `RangeError`。图层尚未挂载时不执行。

时间戳模式把数值当作总时长比例，再由时间戳换算距离。距离模式把它当作轨迹长度比例。跳转会清除已记住的朝向，使旋转按目标线段重新计算，而不是保留原位置的朝向。

暂停时立即绘制目标位置。跳到 `1` 会设置 `finished`，并在 `progress` 后触发 `finished`。跳到小于 `1` 的位置会清除 `finished`。重复设置当前端点（已经是 `0` 又设为 `0`，或已经是 `1` 又设为 `1`）会被忽略。重复设置中间值会重新执行。

播放过程中不会立即绘制，也不会创建第二个动画循环。它重启计时段、清除 `finished`，由现有动画循环在下一帧绘制目标位置。

### `setSpeed(speed, wait = 20)`

修改距离模式速度，单位千米/小时，并返回 Promise。`speed` 必须是大于 0 的有限数值。`wait` 必须是大于等于 0 的有限数值，否则抛出异常。默认等待用于把滑块等连续调用合并为最后一次速度。传入 `0` 会立即生效。

等待期间若发生另一次 `setSpeed` 或 `remove()`，旧 Promise 会正常完成，但不会应用旧速度。距离模式正在播放时，先捕获当前位置，再按新速度计算剩余距离所需时间。时间戳模式或暂停状态下，速度只被保存，供下次距离模式播放使用。

### `setPlaybackRate(rate)`

修改时间戳倍率。`1` 为原速，`2` 为两倍速。倍率必须是大于 0 的有限数值。时间戳模式正在播放时，先按旧倍率累计已播放时间，下一帧再按新倍率从该时间继续。暂停或处于距离模式时，数值会被保存，直到时间戳播放开始或继续。

### `setPlaybackMode(useTimestamp)`

请求的模式已经生效时返回 `true`。请求时间戳模式但时间戳不可用时返回 `false`，并且不做任何修改。

地理位置保持不变。当前距离会转换为时间戳已播放时间，或时间戳播放会转换为距离模式的起点。由于两种模式衡量的量不同，进度数字可能突变。朝向缓存会被清除；播放尚未完成时还会重绘图层。

正在播放时，会在内部停止且不触发 `pause`，完成模式切换后由 `start()` 触发 `start`。已完成的播放保持完成状态，不会重新开始。

### `remove()`

移除可见图层并按“生命周期”中的说明重置播放状态。不会触发 `pause` 或 `finished`。

### `on` 和 `off`

播放器自己处理播放事件。其他事件名以及 Leaflet 事件映射都会转发给 `L.Layer`。

```ts
player.on('start', () => {});
player.on('pause', () => {});
player.on('finished', () => {});
player.on('progress', (progress, position, trackIndex) => {});

player.off('progress', onProgress); // 移除一个监听器
player.off('progress');             // 移除全部 progress 监听器
player.off();                       // 同时移除播放事件和 Leaflet 事件监听器
```

监听器按函数引用匹配。同一函数注册两次也必须移除两次。不传回调的 `on` 不会执行。每次触发前都会复制监听器列表，因此监听器可以移除自身或新增监听器，而不影响本次分发。

`start`、`pause` 和 `finished` 没有参数。`progress` 的参数为：

| 参数 | 含义 |
| --- | --- |
| `progress` | `0` 到 `1`，按当前模式定义计算。 |
| `position` | 播放位置插值得到的 `L.LatLng`。 |
| `trackIndex` | 位于播放位置上或之前的最后一个源轨迹点。 |

每一帧以及每次显式重绘都会触发 `progress`，包括初始挂载、暂停、暂停时跳转和模式切换。自然播放完成时，先触发值为 `1` 的 `progress`，再触发 `finished`。这些事件不走 Leaflet 事件系统。

时间戳模式的 `trackIndex` 按时间戳计算，距离模式按累计距离计算。到达终点时它是最后一个点。它不是最近点估算，也不是轨迹朝向使用的线段索引。

<!-- OPTIONS -->

## 配置项

| 配置 | 默认值 | 限制和行为 |
| --- | --- | --- |
| `speed` | `600` | 千米/小时，必须是大于 0 的有限数值。只在距离模式运行时使用。 |
| `weight` | `8` | 两条折线的像素宽度，挂载时读取。 |
| `markerIcon` | 无 | `L.Icon` 或 `L.DivIcon`。不设置则没有标记，也没有旋转。 |
| `polylineDecoratorOptions` | 见下文 | 传递给 `L.polylineDecorator`。 |
| `passedLineColor` | `#0000ff` | 已播放部分。 |
| `notPassedLineColor` | `#ff0000` | 未播放部分。 |
| `panTo` | `true` | 宿主是 `L.Map` 时，每次重绘调用 `map.panTo(position, { animate: false })`。 |
| `markerRotation` | `true` | 设为 `false` 后不再更新朝向。 |
| `markerRotationMode` | `'track'` | `'track'` 或 `'yaw'`。 |
| `markerRotationOrigin` | `'center'` | 挂载时传给 `setRotationOrigin` 一次。 |
| `markerRotationOffset` | `0` | 角度归一化前追加的度数。 |
| `progress` | `0` | 挂载后的初始位置，范围 0 到 1；`remove()` 会恢复该值。 |
| `useTimestamp` | `false` | 选择时钟。`true` 时时间戳序列必须可用。 |
| `playbackRate` | `1` | 必须是大于 0 的有限数值。 |

播放器继承 `L.Layer`，因此也接受 `L.LayerOptions`，但可见轨迹由独立子图层组成。包含默认值的最终配置位于 `player.options`。其中的 `progress` 和 `useTimestamp` 会随播放更新。它们应作为状态读取，播放变化应通过上述方法完成。

### 默认箭头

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

`offset`、`repeat` 和 `endOffset` 可以是像素值，也可以是 `'10%'` 这样的百分比。装饰器支持的任何符号图案都可以传入。

### 旋转

两种模式都生成从正北顺时针计算的角度，加上 `markerRotationOffset` 后归一化到 `[0, 360)`。

`'track'` 使用播放位置所在线段。方位角通过地图 CRS 的 `latLngToPoint` 在缩放级别 0 计算，因此图标与屏幕上的折线一致，而不是使用大圆方位角。没有地图宿主时使用 `L.CRS.EPSG3857`。短于 `1e-12` 千米的线段会被忽略。播放位置恰好位于顶点时，保留到该顶点结束的线段；进入下一段后才改变朝向。移动不超过 `1e-10` 千米时不更新朝向。跳转或切换模式会强制重新计算。

`'yaw'` 在当前线段上插值 `Yaw`。时间戳模式以时间为比例，距离模式以距离为比例。旋转始终走较短方向：350 度到 10 度会向前转 20 度，而不是向后转 340 度。到达最后一个点，或下一个偏航角不是有限数值时，使用当前偏航角。当前偏航角本身无效时，退回轨迹方向。有效偏航角即使位置没有移动也会应用，因此悬停样本可以原地转向。

图标素材指向东方而不是北方时，使用 `markerRotationOffset: -90`。旋转同时要求设置 `markerIcon` 并加载 leaflet-rotatedmarker。

## 轨迹点

```ts
interface UAVTrajectoryPoint {
    Timestamp: number;      // Unix 秒
    FlightMode: string;
    Lat: number;            // 纬度，单位度，必须是有限数值
    Lon: number;            // 经度，单位度，必须是有限数值
    Alt: number;            // 海拔，单位米，不参与定位
    Pitch: number;          // 俯仰角，单位度，不使用
    Yaw: number;            // 正北顺时针角度
    Roll: number;           // 横滚角，单位度，不使用
    Vx: number;             // X 轴速度，单位米/秒，不使用
    Vy: number;
    Vz: number;
    BatteryRemain: number;  // 剩余电量百分比，不使用
}
```

只有 `Lat`、`Lon`、`Timestamp` 和 `Yaw` 影响播放。其他字段保留是为了让现有飞行记录无需转换结构即可传入。构造函数使用纬度和经度；Leaflet 的 `[lat, lng]` 顺序只用于渲染图层。

## 公开状态

| 字段 | 含义 |
| --- | --- |
| `options.progress` | 当前模式的进度，范围 0 到 1。 |
| `options.speed` | 最近一次请求的距离模式速度。 |
| `options.playbackRate` | 最近一次请求的时间戳倍率。 |
| `options.useTimestamp` | 时间戳模式生效时为 `true`。 |
| `isPaused` | `start()` 前以及 `pause()` 或移除后为 `true`。 |
| `finished` | 到达终点后为 `true`，直到重新播放、跳离终点或移除。 |
| `addedToMap` | 子图层存在时为 `true`，即使宿主只是图层组。 |
| `map` | 当前 `L.Map` 或 `L.LayerGroup`；移除后为 `null`。 |
| `marker` | 移动标记；未设置图标或已卸载时为 `null`。 |
| `passedLine` | 播放位置之前的折线。 |
| `notPassedLine` | 播放位置之后的折线。 |
| `polylineDecorator` | 装饰图层，包含 `setPaths`。 |

总长度、累计距离、已播放毫秒数和动画帧 ID 都是内部数据，不能读取。动画帧尚未执行时，公开字段表示最近一次已渲染的帧。`pause()`、`setSpeed()`、`setPlaybackRate()` 和 `setPlaybackMode()` 会先计入该帧之后经过的时间，再执行操作。

## 边界行为

- 少于两个点、坐标不是有限数值，或速度、倍率、进度、速度延迟无效时，抛出 `RangeError`。
- 时间戳包含非有限值、出现倒序或总时长为 0 时，构造阶段的时间戳模式会抛出异常。同一轨迹仍可在距离模式播放。
- 重复坐标形成零长度线段。距离播放会立即经过它，轨迹旋转会跳过它；只要时间戳不同，偏航角仍可在该位置变化。
- 重复时间戳会使播放位置落在较晚的样本上。
- 重复调用 `start()` 或 `pause()` 是安全的。未生效的调用不会触发事件。
- 播放中的 `setProgress` 要到下一帧才触发事件。暂停时的 `setProgress(1)` 先触发 `progress`，再触发 `finished`。
- `setPlaybackMode` 的内部停止不触发 `pause`，但可能依次触发 `progress` 和 `start`。
- 延迟中的 `setSpeed` 会被 `remove()` 取消。
- `panTo: true` 会在每个渲染帧重新居中，可能与用户拖动地图冲突。需要手动控制视角时设为 `false`。
- 每一帧都会使用 Turf 切分轨迹。轨迹点非常多且渲染变慢时，应先简化样本。
- 轨迹和初始样式在构造时固定。播放另一条轨迹时应创建新的播放器。

## 许可证

MIT


## 构建

```bash
npm install
npm run build
```

Vite 会在 `dist` 生成 ESM、CommonJS 和 UMD，以及合并后的 `dist/index.d.ts`。`npm publish` 会先执行构建。对等依赖不会被打包进去。

```bash
npm publish
```


