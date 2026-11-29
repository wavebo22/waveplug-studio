# AI 拆层 — 交接文档

最后整理：2026-11-28（加了新版分区方案）。给接手「AI 拆层（试验）」的人或 AI。先读 [`docs/README.md`](README.md) 和本文，再动代码。

---

## 0. 现在停在哪里（先看这一节）

| 状态 | 内容 |
|---|---|
| 源码 | `npx tsc --noEmit -p .` 无报错，`npm test` 510 个全过 |
| git | `main`，最新 `f0c18bd fix: 修复 WavePlug 面板启动失败（boardInput 未初始化）`，已推送 GitHub，Windows 已合并并跑过 `update.mjs`（含 helper 编译） |
| Windows 日志 | 06:37 新版本载入，`overlay ready 0.38.7`，没有新报错 |
| **用户还没在 PS 里实测** | 画布拆层（单击 / 拖动 / 八个锚点 / 右键 / 双击、撤销、还原、跟随缩放平移、切软件 / 切文档隐藏）；新的「物体分色」「黑色剪影」两张分区图 |

**接手后的第一件事**：等用户实测画布拆层的反馈。有问题先看日志（第 7 节），没有证据先加日志，不要盲试。

已知小问题（用户没提，暂未修）：

- 鼠标移到锚点上，光标不会变成双向箭头。
- 画布拆层显示时，框内的点击会被 helper 截走，PS 自己的工具点不到框里。用户可以在面板里关掉「在画布上编辑」。
- 价格前的「¥」有时会被并进旁边的文字块。

---

## 0b. 11-29 界面改版（最新，待用户在 PS 实测）

- **旧版分区方案已封存**：面板里不再有「分区方案」切换，只用新版（对比原图）。旧版代码还在 `qwenMaps.ts`（测试仍在用），git 标签 `decompose-maps-v1`。
- **部分列表搬到 WaveLayer**：`src/ui/decomposeSection.ts` 显示在图层列表上方，经 `src/app/decomposeBus.ts` 和工具页卡片通信（两个面板在同一个插件、同一个 JS 环境里）。
  - 一行一个部分：勾选、编号色块（和画布上的框同色）、名字、「文字 / 前景 / 背景」标签。
  - 悬停时画布上框出范围；单击选中（画布上出锚点）；双击建立 PS 选区。
  - 拖一行出去会出现外置垃圾桶（复用 WaveLayer 的拖动卡片和 `layer-drag-trash`），松开就删除这个部分，可以撤销。
  - 头部有 撤销、还原、✕ 结束编辑；底部有「抠完去除背景 / 只抠图」和「开始抠图（N 个）」。
- **工具页卡片精简了**：分析范围、拆分粒度、补充要求、「更多选项」（折叠）、分析画面、结果摘要、查看分区图、开始抠图。去掉了缩略图、列表、「用选区作为范围」和「选中全部范围」。
- **抠图时**：
  - 运行状态带 `quiet`，不显示在画布左下角的生成面板里，结束时也不弹「图片生成完毕」。
  - 改成用 helper 的提示框（`hub.toast`）提示「请不要操作 Photoshop」，步骤变化时更新；分区图做完、抠图完成或停止时，都会提示一声「可以继续操作了」。
  - 抠完自动结束编辑（框和列表收起），并用 `svc.layers.select` 选中抠出的图层，WaveLayer 里能直接看到。`decomposeCut` 现在返回 `layers`。
- 部分带 `layer: "front" | "back"`，在 `parseClassify` 里由组成它的区块按面积决定。

## 1. 这个功能做什么

在「工具」页的「AI 拆层（试验）」卡片里，把一张平面设计图（海报、包装、详情页）拆成 PS 里的独立图层：

1. **分析**：找出画面里有哪些部分（每块文字、每个插画 / 印章 / 图标），每个部分一个范围。这一步不改文档。
2. **调整**：用户在 PS 画布上直接看框、改框、勾掉不要的部分（画布拆层，第 5 节）。
3. **抠图 + 去除**：按顺序做「抠字 → 去字 → 抠图 → 去图」：
   - 每个部分抠成一个普通图层，以部分名命名；
   - 去掉文字的结果合成一个「去除文字」智能对象，去掉图形的合成一个「去除图形」智能对象；
   - 图层顺序：文字在最上，然后是图形（前面的更高）、去除图形、去除文字、原图。原图层不动。

**已定方案（用户确认过，不要改方向）**：

- 抠字 → 去字 → 抠图 → 去图。
- 位置由程序决定：Qwen 画分区图，程序切块编号，DeepSeek 只认「哪些编号是什么、哪些属于同一个东西」，**不报坐标**。原因是 DeepSeek 给的坐标会漂移，上下最多偏约 7%。
- 文字直接从原图取出（不跑 ComfyUI，第 4.4 节）。
- 去除背景只按范围去除（用户的规定）。

---

## 2. 用到的外部东西

| 东西 | 用途 | 在哪配置 |
|---|---|---|
| DeepSeek（`DEEPSEEK_VISION_MODEL`） | 认编号块并归组；没有分区图时的旧路径里，自己找位置 | WavePlug 程序 › 功能设置 › AI 助手 › DeepSeek API Key。**不要用用户的 Key 自己去调** |
| ComfyUI「局部重绘」模式的当前工作流（Qwen） | 生成分区图（整块区域重绘，`resultOnly`）；空提示词 = 移除，用来去字 / 去图 | 局部重绘模式里导入，必须支持空提示词 |
| ComfyUI「抠图」模式的当前工作流（心宝强化抠图） | 抠图形（文字默认直接取出，不走它） | 抠图模式里导入 |
| native helper（`native/overlay`） | 画布上的悬停框、画布拆层的框和鼠标操作 | 与插件强绑定，默认在线，不做没有 helper 的退路 |

---

## 3. 代码地图

| 文件 | 内容 |
|---|---|
| `src/ui/aiDecompose.ts` | 卡片 UI 和整个分析流程 `run()`；结果状态、撤销历史、画布拆层的同步 `syncBoard()` 和输入处理 `d.onBoardInput`；「查看分区图」画廊 |
| `src/ui/app.ts` | 把依赖注入卡片：`decomposeMaps`（生成分区图）、`decomposeCut`（四步抠图去除）、`decomposeFrame`（悬停框）、`decomposeBoard` / `sendBoard`（画布拆层，含跟随循环） |
| `src/core/image/qwenMaps.ts` | 分区图的提示词 `QWEN_MAPS`；`combineMaps()`：检查每张图是否对得上原图，合成文字 / 前景 / 物体色 / 范围等掩码 |
| `src/core/assistant/regions.ts` | `segmentMasks()`：把掩码切成编号块；`drawRegions()`：编号图；`CLASSIFY_SYSTEM` / `classifyRequest()`：给 DeepSeek 的提示；`parseClassify()`：把回答变成部分，并做校准（第 4.3 节） |
| `src/core/assistant/decompose.ts` | `DecomposePart` / `DecomposePlan` 类型、裁剪范围 `cropFor`、去除顺序 `rankRemoval` / `removalOrder`；旧路径（DeepSeek 自己报框 + 放大细化 `applyRefine`） |
| `src/core/image/textAlign.ts` | `inkMap()`：原图的「墨迹」图；旧路径的 `alignTextParts` |
| `src/core/image/textCut.ts` | `maskOver()` / `cutText()`：按形状从原图直接取出文字，解混合，边缘干净 |
| `src/core/image/grid.ts` | 发给 DeepSeek 的网格图；`DIGITS` 点阵数字（编号图也用） |
| `src/core/overlay/protocol.ts` | 插件 ↔ helper 的消息类型；`docToScreen` / `screenToDoc` 坐标换算 |
| `src/core/overlay/hoverFrame.ts` | `frameOnScreen()`：悬停框换算到屏幕，只裁到画布视图 |
| `src/app/overlay.ts` | `decomposeBoard()` 发命令，`onDecomposeInput()` 收事件 |
| `native/overlay/src/board.rs` | 画布拆层窗口：命中测试、拖动、绘制（纯函数，有测试）+ Win32 实现（分层窗口、低级鼠标钩子） |
| `native/overlay/src/frame.rs` | 悬停框窗口（PS 不在前台时隐藏） |
| `native/overlay/src/protocol.rs` / `host.rs` | `Command::DecomposeBoard`、`Event::DecomposeInput` 和分发 |
| 测试 | `tests/decompose_regions.test.ts`（切块、编号图、归组、校准、直接取字）、`tests/qwen_maps.test.ts`、`tests/text_align.test.ts`、`tests/assistant_decompose.test.ts`、`tests/hover_frame.test.ts`；Rust：`board.rs` 里 3 个 |

面板的本地设置（`localStorage`）：`wp.decompose.detail`（粗 / 中 / 细）、`.refine`、`.clean`（不去除 / 按范围去除）、`.scope`（整个画面 / 当前选区）、`.maps`（用分区图）、`.textDirect`（文字直接取出）、`.onCanvas`（在画布上编辑，默认开）。

---

## 4. 分析流程（`aiDecompose.ts` 的 `run()`）

### 4.1 取图

按 `visionSize()` 取文档（或选区）的缩略像素 `px`，最大约 1300×1300。整个分析都在 `px` 的分辨率上做，最后按 `scale = px.width / 区域宽` 换回文档像素。

### 4.2a 分区方案：新版（对比原图，默认）和旧版（上色）

面板的「分区方案」可以切换（`wp.decompose.mapScheme`，默认 `v2`）。旧版的代码原样保留，git 标签 `decompose-maps-v1` 是换方案之前的状态。

**新版**（`src/core/image/diffMaps.ts`，`QWEN_MAPS_V2`）。旧版让 Qwen 重画、上色，重画会挪位、变粗、漏东西，白底上的浅色图形也分不出来。新版只让 Qwen **删东西**，剩下的保持原样，再和原图比较：

| key | 名字 | 提示词要点 | 检测方式 |
|---|---|---|---|
| `noText`（必需） | 去掉文字 | 删掉所有文字，用周围背景补全，其余不动 | 和原图比，变了的 = 文字 |
| `plate` | 只留背景 | 删掉文字和图形，淡的、细的、投影也删 | 和原图比，变了的 = 全部内容（`extent`） |
| `noArt` | 去掉图形 | 删掉所有图形，文字和背景不动 | 和原图比，变了的 = 图形；文字块大部分也被它删掉的算图形（印章） |
| `colours` | 前景主体 | 只留最前面的主体（花瓶、器物、人物、产品），背后的远景、树影、建筑剪影、色块都删掉；每个主体涂一种鲜艳纯色 | 轮廓要落在前三张找到的东西或原图的边上（≥ 0.85）。它盖住的图形是前景，其余是背景，两边分开切块，DeepSeek 不能把前景和背景归成一个部分；它也补上前三张漏掉的淡色部分 |

比较的步骤：

1. `bestShift`：找整体平移，范围 ±12px，找到后用 `shiftPic` 移回来。
2. `changedMask`：3×3 模糊，去掉整体色偏。在 ±2px 内找最像的像素，比不上的才算变了。阈值取图自己的噪声中位数 ×3+8，限在 12–60。再去掉零散点，把连着的淡色部分（阈值的 45%，最多往外 8 步）补进来。
3. 每张删除图能不能用：
   - 变了的面积在 `MIN_FILLED` 到 60% 之间；
   - 变了的地方要「没有出现原图没有的内容」，比例 ≥ `MIN_DIFF_FIT 0.85`。
4. 「查看分区图」里多一张「对比结果」：红 = 文字，紫 = 前景图形，蓝 = 背景图形，绿 = 只有「只留背景」删掉的，橙 = 哪张都没动的原图内容。

`combineDiffMaps` 输出的 `CombinedMaps` 和旧版格式一样，另带 `diff: true`。后面的切块、DeepSeek 辨认、校准都不变；`segmentMasks` 只是在 `diff` 时换一条印章规则。测试在 `tests/diff_maps.test.ts`。

**新版还没在真实图上跑过**。提示词和阈值都要看 `decompose maps` 日志（带 `scheme`、每张的 `shift` 和 `share`）以及调试图再调。

### 4.2 旧版：分区图（Qwen）→ 编号块 → DeepSeek 辨认

1. `decomposeMaps()`（app.ts）依次跑 `QWEN_MAPS` 的四张图。每张都用局部重绘工作流，对整块区域重绘（全白选区掩码，`resultOnly`），再用 `fitToArea` 对齐。**第一张必须成功，后面的失败了可以跳过。** 开了调试文件时，会存 `decompose_${key}_raw.png` 和 `decompose_${key}.png`。

   | key | 名字 | 规则 |
   |---|---|---|
   | `magenta` | 文字品红 | 背景变白，文字变品红，图形保持原色；白色的烟雾、热气变浅灰 |
   | `artOnly` | 只留图形 | 删掉文字和背景，只留图形 |
   | `instance` | 物体分色 | 删掉文字，每个独立图形整体涂一种纯色 |
   | `silhouette` | 黑色剪影 | 所有非背景的东西涂成实心黑剪影，淡的、半透明的也要涂 |

   `black`（文字变黑）和 `textOnly`（只留文字）的提示词还在，现在没在用。

2. `combineMaps(maps, inkMap(px))` 检查每张图：
   - **精确度**：图上画的前景有多少落在原图的墨迹附近，要 ≥ `MIN_PRECISION = 0.85`。不查「召回」，因为 Qwen 常常漏画背景插画；`agree` 只记日志。
   - 前景几乎为空（< `MIN_FILLED`）的图不采用。
   - 判断前景时，白的阈值自适应：`whiteLevel` 取中位数 − 9，限在 200–246。热气约 240，纸约 253，固定阈值会把热气漏掉。
   - 输出：`text`、`fg`、`textOnly`、`artOnly`、`instance`（`colourGroups`，24 个色相桶）、`extent`（剪影 ∪ 前景，校准时的边界）、`missed`（原图上有墨迹、但所有图都没画到的地方，4px 以内不算）、`ok`（品红图通过）、`checks`（每张图的精确度和是否采用）。
   - `ok` 为假时退回旧路径（4.5）。
3. `segmentMasks()` 切块：
   - 文字按行切（品红）。
   - 图形按前景的连通块切，类型分 `graphic` / `line` / `dot`。
   - 漏画区域从原图补回：膨胀 1% 长边，面积 ≥ `MISSED_AREA 0.002`。
   - 同一物体色、相距 3% 长边以内的图形块先合并（`mergeGroups`）。
   - 印章判定（`isArt`）：
     - 有 `textOnly` 图时，`t < 0.3 && a > 0.4`；
     - 没有时，`artOnly` 和 `instance` 都 > 0.6、接近方形、面积 ≤ 1%。
     - 必须两张图都同意，因为「只留图形」那张会把书法标题也留下。
   - 最多 `MAX_REGIONS = 90` 块。
4. `drawRegions()` 画编号图（彩色框 + 左上角编号，字号随图放大）。和 `classifyRequest()` 的编号列表（类型、位置、大小、「物体色 A」）一起发给 DeepSeek。DeepSeek 只回编号的分组和名字。
5. `parseClassify()` 把分组变成部分，然后**校准**（4.3）。DeepSeek 没归类的块标「未分类」，不勾选。

### 4.3 校准（`parseClassify` 的 `calib` 参数）

- **吸收**：没被归类的块，如果超过 60% 的像素落在某组的框附近，就并入那一组。附近的范围是 1.5% 长边，同一物体色时放宽到 3 倍。
- **补边**：每个部分在 `extent` 内做测地膨胀，把漏掉的边补上，但不会长进别的部分已经占有的像素。文字每步 2px；物体每步 max(3, 1.2% 长边)。
- 输出的框就是补边之后的框（用户要求：默认给扩展后的框）。每个部分带 `mask`（精确形状）和 `regions`（由哪些编号组成）。

### 4.4 文字直接取出（`textCut.ts`）

打开「文字直接取出」后，凡是有 `mask` 的文字部分都不跑心宝：

- 在形状周围的一圈里取纸色。按邻域取平均，因为色块和渐变会让纸色变化。
- 形状内离纸色最远的 40% 像素取中位数，作为字色。
- 每个像素的不透明度 = 它从纸色往字色走了多远，再把颜色从纸色里解混合出来。这样抗锯齿边缘干净，不带白边。
- 形状的分辨率比文档低时（参数 `k`），边缘搜得更宽。

### 4.5 旧路径（没有分区图或分区图不合格）

DeepSeek 同时看两次带网格的图，一次找图像，一次找文字，各自报框（`combineAnswers` / `parseDecomposeAnswer`）。可选「放大细化」：每个部分裁一张局部图再问一次（`applyRefine`）。最后 `alignTextParts` 把框对到原图的墨迹上。对不上的标「未校准」，不勾选。

### 4.6 结果

`result = { docId, area, plan, notes, gallery, ... }`。`notes` 显示在卡片里，说明哪张图没采用、哪些块没归类等。「查看分区图」画廊列出每张 Qwen 图和编号图，每张注明「画的东西 N% 在原图上」或「是空的」。画廊用 flex 布局，UXP 不支持 CSS grid，用了 grid 会点不开。

---

## 5. 画布拆层（直接在 PS 画布上编辑）

用户要求：所有编辑都在 PS 画布上做，面板里不再额外加界面，不用回车确认，可以撤销，可以还原到最初的识别结果。

### 5.1 数据流

```
aiDecompose.syncBoard()              每次 render() 末尾
  → d.board(docId, parts[], active)   文档像素：rect、label、color、dim(勾掉的)
  → app.ts decomposeBoard()           记下 boardWant，启动跟随循环
  → sendBoard()                       每 300ms (FOLLOW_MS) 读一次 canvasView；视图或内容变了才发送
      docToScreen → overlay.decomposeBoard({ parts, clip: view, active })
  → helper Command::DecomposeBoard → board::set(Board)

helper 鼠标钩子 → Event::DecomposeInput { action, id, left/top/right/bottom? }
  → overlay.onDecomposeInput → app.ts screenToDoc → boardInput({ action, index: id-1, rect })
  → aiDecompose d.onBoardInput 处理
```

- 部分的 `id` = 下标 + 1（0 留给「没有」）。
- 只在当前文档就是分析的文档时显示；切文档时清掉，切回来再显示。
- 框只裁到**画布视图**（`clip = view`），不裁到图片范围。用户明确要求：超出图片的框要保留，这样才能看到画面外的东西在哪。悬停框（`hoverFrame.ts`）用同一套逻辑。
- 只在 PS 位于前台时显示：`board.rs` 和 `frame.rs` 都有一个 250ms 的 `PRESENCE_TIMER`，用 `crate::win::photoshop_present()` 判断。切到其他软件就隐藏。

### 5.2 helper 端（`board.rs`）

- 纯函数部分（有测试）：
  - `hit(b, x, y, grab)`：先测选中部分的八个锚点，再测包含该点的最小部分。
  - `drag_rect(from, grip, dx, dy, min)`：移动或按锚点改大小。
  - `render(...)`：画在 clip 范围内的预乘 BGRA 位图上。
    - 边框画在框外；
    - 标签贴在框上方；
    - 悬停的部分填充半透明（alpha 34）；
    - 选中的部分画八个锚点；
    - 勾掉的部分（dim）画淡。
- Win32 部分：
  - 窗口类 `WavePlugDecomposeBoard`，分层窗口（`UpdateLayeredWindow`），`WS_EX_TRANSPARENT`，不激活。
  - 用 `WH_MOUSE_LL` 低级鼠标钩子读鼠标：
    - 移动：更新悬停或拖动；
    - 左键按下在某个部分内：吃掉这次点击，选中并开始拖动；在 `GetDoubleClickTime` 之内再按一次 = 双击；
    - 左键抬起：移动过就发 `edit`（新框）；
    - 右键按下：发 `toggle`。
  - 标签文字用 GDI `TextOutW`（Microsoft YaHei UI）渲染，结果缓存。

### 5.3 插件端动作（`aiDecompose.ts` 的 `d.onBoardInput`）

| action | 效果 |
|---|---|
| `hover` | 面板记下悬停的部分 |
| `select` | 选中这个部分（画出锚点） |
| `dblclick` | 在 PS 里建立这个部分的选区 |
| `toggle`（右键） | 勾掉 / 勾回（`skip` 集合），可撤销 |
| `edit`（拖动结束） | 换成新框（`withManualBox`，同时清掉 `mask`，裁剪范围重算），可撤销 |

撤销用快照（`parts` + `skip`），保存在 `history` 里；`initial` 是分析刚完成时的快照。「撤销」和「还原到最初识别结果」两个按钮在卡片的编辑行里。还原本身也可以撤销。开着画布拆层时，面板里的缩略图和列表会隐藏，只留一行说明（`boardInfo`）。

---

## 6. 抠图 + 去除（app.ts 的 `decomposeCut`）

- 一个部分跑一次抠图工作流。一张掩码同时抠多个部分的结果是糊的，所以每次只抠一个；每次都读前面几次留下的画面。
- 去除按 `rankRemoval` / `removalOrder` 给出的顺序，一处一处去。读取画面时，所有抠出的图层都要先隐藏。
- 开始前先检查移除工作流（必须支持空提示词）。不要等抠完十个才发现不能去除。
- 抠图期间占用 `run`，生成页不能同时开始；「取消」会停止拆层。
- 返回 `{ done, failed, stopped, background }`，卡片里显示用时和失败的部分。

---

## 7. 调试和部署

**日志**（Windows，WavePlug 的 `reports/` 目录）：

- `uxp_runtime.log`：
  - `decompose maps`：每张图的精确度、是否采用；
  - `decompose classify`：编号块、分组、DeepSeek 原始回答；
  - `decompose` / `decompose refine` / `decompose align`：旧路径；
  - 启动错误。
- `overlay_runtime.log`：helper 的日志（`overlay ready <版本>`、画布拆层相关）。

**复现分区图问题**：

- 打开调试文件开关，保存的 `decompose_*.png` 就是 Qwen 的原图和对齐后的图。
- 送进 ComfyUI 的原图在 ComfyUI 的 `input\waveplug\wp_*_image.png`。
- 用这两样可以在 Mac 上写测试离线复现。

**部署**：

- Mac clone 是 `~/waveplug-studio`：提交（中文、面向用户，会显示在插件「已更新」弹窗里）→ 推送到 GitHub。
- mainpc 连不上 GitHub，要经 SMB 推提交，再用 ssh 合并，然后在 Windows 上跑 `node scripts\update.mjs`。它会一起编译 helper，日志里看到 `restarting helper: exe updated` 就是换好了。
- 只编译 helper：`ssh mainpc-design "cd /d G:\waveplug\studio\native\overlay && cargo build --release"`。

**坑**：

- **TDZ**：`createAiDecompose()` 构造时就会调用 `d.onBoardInput` 和 `render() → syncBoard() → d.board`。app.ts 里它们用到的 `let` / `const` 状态必须声明在卡片创建**之前**，函数要写成 `function` 声明。否则面板启动就失败：「Cannot access 'boardInput' before initialization」（`f0c18bd` 修的就是这个）。
- **UXP 不支持 CSS grid**，用 flex。
- 加新的 helper 命令或事件，要同时改三处：`protocol.rs`、TS 的 `OverlayCommand` / `HelperEvent` 联合类型、`protocol.ts` 的解析分支。否则 tsc 报错，或者事件被丢掉。
- PS 的 UXP 9.4.1 偶尔会在 `dynamic-torqnative.dll` 崩溃。30 天里在同一偏移崩了 6 次，和拆层代码无关。

---

## 8. 可以接着做的

- 根据用户实测画布拆层的反馈修问题。
- 光标在锚点上变成双向箭头：在 `board.rs` 的钩子里，命中锚点时 `SetCursor`。
- 框内点击被截走：考虑只在按住修饰键时截，或者只截选中部分的点击。改之前先问用户。
- 「¥」被并进旁边的文字：在 `segmentMasks` 的文字行合并规则里，给孤立的符号单独判断。
- 看新的「物体分色」「黑色剪影」两张图在真实图上是否稳定：看 `decompose maps` 日志里的精确度。
