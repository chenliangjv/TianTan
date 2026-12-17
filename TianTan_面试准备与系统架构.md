# TianTan 天坛三维可视化系统

## 面试准备与系统架构说明

> 本文基于当前工作区中的 `backend` 和 `frontendcg` 代码整理，目标是帮助面试时用一套清晰的逻辑讲明白：系统解决什么问题、整体架构如何拆分、关键链路怎样工作、为什么这样设计，以及当前实现有哪些边界和可以继续改进的地方。

---

## 1. 一分钟项目介绍

TianTan 是一个面向天坛数字遗产管理的三维可视化与数据管理系统。它不是单纯的三维模型展示页面，而是把多种空间数据和业务资产统一纳入一个数字档案平台：

- 三维模型：以 GLB、JSON、纹理等文件构成的层级模型，支持八叉树和 LOD 调度。
- 点云数据：支持 Potree 2.0 数据集，使用 `metadata.json`、`hierarchy.bin` 和 `octree.bin`。
- 高斯场景：支持 RAD 主体文件和可选的 `environment.ply` 天空高斯。
- 设计图：支持 PNG、JPG、JPEG 图像入库、缩略图生成和交互式预览。
- 病害标注：在三维模型中记录病害类型、严重程度、三维坐标和描述。
- 数据统计：统计模型、点云、高斯场景、设计图、病害和异步入库任务。

系统的核心思路是：

> 数据库保存可查询、可统计、可关联的元数据；大体积的模型、点云、高斯和图片文件保存在文件系统；前端按需加载和渲染，后端负责索引、校验、调度和生命周期管理。

面试时可以这样概括：

> 我负责的是一个基于 Vue 3、Three.js、Potree 和 Spring Boot 的三维数字遗产系统。后端拆成 Gateway、数据服务和 LOD 调度服务三个模块。数据服务负责资产入库、元数据管理、文件流式读取和统计；调度服务通过 WebSocket 接收前端相机状态，结合八叉树包围盒做视锥体裁剪和屏幕空间误差判断，返回当前应该加载的节点。大文件不直接进数据库，而是以相对路径和摘要信息落库，实际内容放在文件系统中，并通过 Range 请求支持点云和高斯的增量读取。

---

## 2. 系统解决的问题

传统的三维展示项目经常遇到几个问题：

1. 模型文件太大，浏览器一次性加载会导致首屏慢、内存高甚至崩溃。
2. 点云和高斯数据通常是二进制大文件，不能像普通 JSON 一样全部读入内存。
3. 数据入库需要同时处理文件复制、格式校验、数据库记录和异常清理。
4. 仅有“文件目录”不能支持业务查询，需要把模型、八叉树、节点、文件和病害建立结构化关系。
5. 直接删除数据库记录可能留下磁盘垃圾，先删除文件又可能在事务回滚时造成数据丢失。
6. 三维场景和后台数据服务的请求频率、数据量和实时性与普通 CRUD 页面不同。

TianTan 的设计就是围绕这些问题展开的：

- 使用八叉树组织模型节点。
- 使用服务端 LOD 调度避免前端自己维护完整节点树。
- 使用文件系统保存大文件，数据库只保存元数据和相对路径。
- 使用异步任务处理上传和入库。
- 使用 `Range`、`ETag`、缓存头和文件流降低传输成本。
- 使用校验、哈希去重、路径规范化和提交后清理保证数据一致性。

---

## 3. 总体架构

### 3.1 架构图

```text
┌──────────────────────────────────────────────────────────────┐
│                        Browser / 浏览器                      │
│                                                              │
│  Vue 3 + Vite + Vue Router                                  │
│  ├─ 模型展示：Three.js + GLB/节点文件 + LOD                 │
│  ├─ 点云展示：Potree 2.0 + Range 请求                       │
│  ├─ 高斯渲染：iframe + bundled Spark viewer                 │
│  ├─ 设计图预览：缩略图、原图、缩放、拖拽、全屏               │
│  ├─ 数据管理：上传、任务进度、删除、分类                    │
│  └─ 信息统计：资产汇总、容量、趋势、任务状态                │
└───────────────┬───────────────────────────┬─────────────────┘
                │ HTTP / REST               │ WebSocket
                ▼                           ▼
┌───────────────────────────┐   ┌────────────────────────────┐
│ Gateway Service :8080     │   │ Scheduling Service :8083   │
│ Spring Cloud Gateway      │   │ Spring WebSocket            │
│                           │   │ OpenFeign -> Data Service   │
│ /api/data/**              │   │ 相机参数、视锥体、LOD选择    │
│ -> Data Service :8081     │   └──────────────┬─────────────┘
│ /api/scheduling/**        │                  │
│ -> Scheduling :8083       │                  │ 查询八叉树节点
│ CORS / 超大上传转发       │                  ▼
└──────────────┬────────────┘   ┌────────────────────────────┐
               │                │ Data Service :8081         │
               │                │ Spring MVC / JPA / MySQL   │
               │                │ 资产入库、元数据、文件流     │
               │                │ 统计、病害、任务状态         │
               │                └──────────────┬─────────────┘
               │                               │
               ▼                               ▼
       ┌───────────────┐              ┌──────────────────────┐
       │ MySQL         │              │ File System          │
       │ 元数据与索引   │              │ models/              │
       │ 任务状态       │              │ pointclouds/         │
       │ 统计所需字段   │              │ gaussians/            │
       └───────────────┘              │ design-images/       │
                                      │ temp/                │
                                      └──────────────────────┘
```

### 3.2 模块职责

| 模块 | 端口 | 技术 | 主要职责 |
|---|---:|---|---|
| `frontendcg` | 5173 开发端口 | Vue 3、Vite、Vue Router | 页面、三维渲染、上传交互、实时调度请求 |
| `gateway-service` | 8080 | Spring Boot、Spring Cloud Gateway、WebFlux | 统一入口、路由转发、CORS、WebSocket/大文件请求转发 |
| `data-service` | 8081 | Spring Boot、Spring MVC、Spring Data JPA、MySQL | 资产元数据、入库、文件访问、统计、病害管理 |
| `scheduling-service` | 8083 | Spring Boot、WebSocket、OpenFeign | 接收相机信息、计算可见八叉树节点、返回 LOD 结果 |
| MySQL | 3306 | MySQL 8 | 保存结构化元数据、任务、病害、统计基础数据 |
| 文件存储 | 配置项 | Windows/Linux 文件系统 | 保存 GLB、JSON、RAD、PLY、Potree 二进制和图片原件 |

### 3.3 为什么拆成三个后端服务

这三个模块的拆分并不是为了追求“微服务数量”，而是因为它们的运行特征不同：

- Gateway 是入口层，适合处理路由、跨域和协议转发。
- Data Service 是持久化和资产管理中心，主要是 HTTP CRUD、文件流和数据库事务。
- Scheduling Service 是实时计算服务，使用 WebSocket，计算逻辑和数据服务的普通 CRUD 生命周期不同。

这样拆分之后：

1. 前端只需要面向 Gateway，部署时可以隐藏 8081 和 8083。
2. LOD 计算不会和数据入库、统计查询混在同一个应用中。
3. 数据服务可以独立扩容或迁移数据库、文件存储。
4. 调度服务通过 Feign 访问数据服务，保留了清晰的服务边界。

当前实现仍然是单机或单服务器部署友好型架构：三个 JAR 可以部署在同一台 Linux 服务器上，服务之间通过本机端口通信。

---

## 4. 技术栈与版本

### 4.1 前端

- Vue 3
- Vite 7
- Vue Router 4
- Three.js `0.160.1`
- `potree-core` `2.0.15`
- 原生 Fetch API
- WebSocket API
- Vite 开发服务器代理 `/api`

前端页面入口在 `frontendcg/src/main.js`，路由包括：

```text
/             首页
/model        三维模型
/pointcloud   点云
/gaussian     高斯场景
/design       设计图
/manage       数据管理
/stats        信息统计
```

### 4.2 后端

- Java 17
- Spring Boot 3.2.4
- Spring Cloud 2023.0.1
- Spring Cloud Gateway
- Spring Web MVC
- Spring WebSocket
- Spring Data JPA
- MySQL Connector/J
- H2 测试数据库
- OpenFeign
- Jackson、Fastjson
- Lombok

父工程在 `backend/pom.xml`，包含：

```text
backend/gateway-service
backend/data-service
backend/scheduling-service
```

### 4.3 两种 Three.js 运行时

这是面试中可以主动讲清楚的一个细节。

- 主应用使用 `frontendcg` 的 npm 依赖 `three@0.160.1`，服务模型和点云页面。
- 高斯查看器是一个独立的浏览器运行时，位于 `frontendcg/public/gaussian-viewer`。
- 高斯查看器通过 `importmap` 加载其内置的 Three.js 和 Spark 模块，避免与主应用的 Three.js 版本互相污染。

这种隔离的原因是高斯渲染器对 Three.js 版本有固定要求，直接把两个版本混进同一个模块依赖树，容易出现类型、Shader 或渲染器行为不兼容。

---

## 5. 请求链路

### 5.1 普通 REST 请求

以查询模型列表为例：

```text
Browser
  -> GET /api/data/models/list
  -> Gateway :8080
  -> route Path=/api/data/**
  -> Data Service :8081
  -> ModelDataController
  -> DataIngestionService / Repository
  -> MySQL
  -> JSON response
```

开发环境中，Vite 将 `/api` 代理到 `http://localhost:8080`。生产环境中，浏览器直接访问 Gateway 的 8080 端口，Gateway 再按路径转发。

### 5.2 WebSocket 请求

模型页面会创建：

```text
ws://host/api/scheduling/ws
```

生产环境中通常是：

```text
Browser -> Gateway :8080 -> Scheduling Service :8083
```

调度服务返回的是当前可见节点 ID，而不是完整模型文件。这让前端只会请求当前视野中需要的节点。

### 5.3 大文件请求

大文件请求分为两类：

1. 模型节点文件：
   - 通过 `/api/data/files/{octreeId}/{nodeCode}/{fileName}` 访问。
   - 数据库查找节点和文件的相对路径。
   - 文件本体从磁盘流式写入响应。
2. 点云和高斯文件：
   - 支持 `Range`。
   - 根据请求区间使用 `FileChannel` 定位读取。
   - 返回 `206 Partial Content`、`Content-Range` 和 `Accept-Ranges`。

这种方式避免把几十 GB 文件一次性读入 JVM 堆内存。

---

## 6. 数据模型设计

### 6.1 设计原则

当前系统采用“数据库元数据 + 文件系统内容”的混合存储方式：

```text
MySQL:
  id、名称、格式、状态、数量、包围盒、时间、哈希、相对路径

File System:
  GLB、JSON、纹理、RAD、PLY、metadata.json、hierarchy.bin、octree.bin、图片原件
```

不把模型文件的二进制内容直接放进 MySQL，主要原因是：

- 大文件存储在数据库中会增加备份、恢复和传输压力。
- 前端渲染需要文件级、区间级访问，而不是一次查询一个 BLOB。
- 文件系统更适合静态内容缓存和 Nginx/CDN 分发。
- 数据库只保存业务索引，统计查询更轻。

### 6.2 三维模型相关表

#### `model_info`

保存一个逻辑模型：

- `id`
- `name`
- `dataCategory`
- `type`：`SINGLE_OCTREE` 或 `MULTI_OCTREE`
- 创建时间、上传时间、上传者

#### `octree_info`

一个模型可以对应一个或多个八叉树：

- `modelId`
- `name`
- `rootNodeCode`

多八叉树模型适合由多个区域、分区或独立根节点组成的场景。

#### `octree_node`

保存八叉树节点的索引：

- `octreeId`
- `nodeCode`
- `parentCode`
- AABB 包围盒：`minX/minY/minZ`、`maxX/maxY/maxZ`
- 模型节点的三角形数、顶点数
- 点云节点的点数、数据大小、数据格式
- 子节点数量

#### `node_file`

保存节点目录中的文件：

- `nodeId`
- `fileName`
- `fileType`
- `filePath`
- `fileSize`

注意 `filePath` 是相对存储根目录的路径，不保存任意用户绝对路径。

### 6.3 点云表 `point_cloud_model_info`

点云不再将每一个 Potree 二进制节点都建成数据库记录，而是保存一个数据集级元数据：

- 数据集名称和唯一 `storageKey`
- 格式：`POTREE_2`
- 数据集根目录相对路径
- 点数、编码方式
- 层级深度、步长、首块大小
- Bounding Box
- scale、offset
- 总大小
- 状态、创建时间、上传时间

真正的三个核心文件保存在：

```text
{storage.root-path}/pointclouds/{storageKey}/
├── metadata.json
├── hierarchy.bin
└── octree.bin
```

### 6.4 高斯表

#### `gaussian_model`

保存一个高斯场景：

- 名称、状态
- `storageKey`
- `contentKey`
- 源高斯数量
- 含 LOD 的总高斯数量
- RAD chunk 数
- RAD 版本
- 主体和天空包围盒 JSON
- transform、初始相机 JSON
- 是否默认打开天空
- 总大小和时间

#### `gaussian_asset`

保存场景关联的实际文件：

- `role`：`MAIN` 或 `SKY`
- `format`：`RAD` 或 `PLY`
- 原始文件名
- 相对路径
- 文件大小
- SHA-256
- 高斯数量

同一个场景的 `model_id + role` 唯一，防止一个场景出现多个主体文件或多个天空文件。

### 6.5 设计图表 `design_image`

保存：

- 图纸名称和原始文件名
- PNG/JPEG 格式
- 宽高
- 文件大小
- SHA-256 内容哈希
- UUID 存储目录
- 创建时间

实际存储结构：

```text
{storage.root-path}/design-images/{uuid}/
├── original
└── thumbnail.png
```

### 6.6 病害相关表

`disease_annotation` 保存病害主记录，`disease_point` 保存三维点：

```text
disease_annotation
  └── 1:N disease_point
```

病害记录包括：

- 所属模型
- 所属构件或单体 ID
- 病害类型
- 严重程度
- 记录日期、记录人
- 描述
- 坐标系
- 模型版本
- 状态

删除病害时使用 `status = DELETED` 的软删除方式，保留历史记录。

### 6.7 异步任务表 `ingestion_task`

入库任务包括：

- `taskId`
- 数据目录
- 数据类型：模型、点云、高斯
- 模型名称
- 状态：`PENDING`、`RUNNING`、`SUCCESS`、`FAILED`
- 任务消息
- 节点总数与已处理节点数
- 文件总数与已处理文件数
- 创建和更新时间

前端通过任务 ID 轮询 `/api/data/tasks/{taskId}`，展示进度和状态。

---

## 7. 三维模型入库与 LOD

### 7.1 模型目录识别

模型入库支持：

- 服务端已有目录入库：`POST /api/data/models/ingest?dataPath=...`
- 浏览器选择文件夹上传
- ZIP 压缩包上传

上传目录或 ZIP 会先进入临时目录，再交给异步任务。这样请求线程只负责接收文件并创建任务，不会一直阻塞到整个模型解析结束。

模型目录会被识别为两类：

```text
单八叉树：
model/
├── 1/
├── 10/
└── ...

多八叉树：
model/
├── octree-a/
│   └── 1/
└── octree-b/
    └── 1/
```

代码通过一级子目录是否全部为数字来判断：

- 一级目录都是数字：认为是单八叉树。
- 存在非数字一级目录：认为是多八叉树。

### 7.2 入库流程

```text
1. 创建 ingestion_task
2. 异步线程开始执行
3. 扫描目录，预估节点数和文件数
4. 创建 model_info
5. 创建 octree_info
6. 递归处理节点目录
7. 读取每个节点的 JSON
8. 提取包围盒、三角形数、顶点数、子节点数
9. 复制节点文件到 storage/models
10. 写入 node_file 相对路径
11. 更新任务进度
12. 成功或失败
```

节点文件的磁盘路径大致为：

```text
{category}/{octreeId}/{modelName}/{nodePath}/{fileName}
```

例如：

```text
models/12/某建筑/1/10/10.glb
```

数据库中只保存这个相对路径，下载时再拼接 `storage.root-path`。

### 7.3 为什么不把整个入库过程放进一个大事务

模型可能有成千上万个节点和文件。如果一个异步任务包含一个持续很久的大事务，会产生：

- 持久化上下文不断积累，内存上涨。
- 数据库事务长时间占用连接。
- 回滚成本很高。
- 单个坏文件可能导致整个大事务回滚。

当前代码将目录扫描、文件复制和分步数据库写入拆开，失败时显式清理已经创建的模型记录和文件。代码注释中也明确指出，去掉大范围 `@Transactional` 是为了避免大文件加载导致 OOM 或事务超时。

这是一种工程上的取舍：

- 优点：适合大数据量，能持续反馈进度。
- 代价：需要自己设计失败清理和幂等策略。

### 7.4 前端模型加载流程

`frontendcg/src/pages/ModelPage.vue` 的主要流程：

```text
1. GET /api/data/models/list
2. 用户选择模型
3. GET /api/data/models/{modelId}/octrees
4. 设置根节点 ID
5. 请求根节点 JSON，得到初始包围盒
6. 初始化相机和 Three.js 场景
7. 连接 /api/scheduling/ws
8. 根据相机移动发送可见性请求
9. 接收 visibleNodes
10. LOD 控制器加载/卸载节点文件
```

前端的相机更新有两个重要控制：

- 约 90ms 防抖，避免鼠标拖动时每一帧都发 WebSocket 消息。
- 同一时间只允许一个调度请求在飞，上一请求返回后才处理下一次积累的变化。

这可以避免高频相机变化把调度服务和浏览器网络队列打爆。

---

## 8. 服务端 LOD 调度算法

### 8.1 为什么放在服务端

如果前端自己加载完整八叉树：

- 首次加载需要传输全部节点索引。
- 不同客户端都重复做相同的树结构解析。
- 大型模型的节点数量会增加浏览器内存压力。
- 调度策略难以统一更新。

当前由 `scheduling-service` 保存和缓存八叉树结构，前端只发送相机状态。

### 8.2 请求数据

前端通过 WebSocket 发送类似结构：

```json
{
  "requestId": 42,
  "action": "updateVisibility",
  "dataType": "MODEL",
  "octreeIds": [12, 13],
  "viewportHeight": 900,
  "cameraFov": 60,
  "camera": {
    "position": [120.0, 80.0, 95.0]
  },
  "frustum": [
    [nx, ny, nz, d],
    [nx, ny, nz, d]
  ]
}
```

请求中的关键数据：

- 当前相机位置。
- 相机视场角。
- 视口高度。
- 六个视锥体平面。
- 一个或多个八叉树 ID。
- 请求序列号。

### 8.3 八叉树缓存

调度服务通过 Feign 调用：

```text
GET /api/data/octree/{octreeId}/nodes
```

第一次访问某个八叉树时：

1. 从数据服务拉取节点列表。
2. 根据 `parentCode` 建立父子关系。
3. 保存根节点列表。
4. 放入 `ConcurrentHashMap<Long, ModelOctree>`。

之后相同八叉树不再重复访问数据库。

这个缓存成立的前提是：已入库八叉树被视为不可变结构。模型如果被删除，需要考虑缓存失效，这也是后续可以增强的地方。

### 8.4 可见性判断

每个节点的选择大致分为两步：

#### 第一步：视锥体裁剪

使用节点 AABB 和六个视锥体平面判断：

```text
如果节点完全在任一平面外：
    不加载
否则：
    继续判断细化
```

如果节点包围盒缺失或包含无效值，代码不会直接裁剪，而是保守地认为可见，避免由于导出器的哨兵包围盒导致模型永久出现空洞。

#### 第二步：屏幕空间细化

代码使用节点包围盒对角线、相机距离、视口高度和 FOV 估算投影像素尺寸：

```text
focalLength = viewportHeight / (2 * tan(FOV / 2))
projectedPixels = diagonal * focalLength / distance
```

当前阈值：

```text
MODEL_REFINE_PIXELS = 180
```

如果：

- 节点有子节点；
- 节点投影尺寸大于等于 180 像素；

则递归检查子节点。

如果某些可见子节点无法被选中，算法会保留父节点作为覆盖兜底，避免子节点还没加载完成时出现裂缝或空白。

### 8.5 响应数据

```json
{
  "action": "updateVisibility",
  "requestId": 42,
  "visibleNodes": [
    "12_1",
    "12_10",
    "12_101"
  ]
}
```

前端只接受与当前 `requestId` 对应的响应，过期响应会被丢弃，防止网络延迟导致旧视角覆盖新视角。

### 8.6 面试时怎么解释这个算法

可以用这段话：

> 我们不是简单地按距离加载模型，而是先做视锥体裁剪，再用屏幕空间投影尺寸决定是否继续细化。距离相同的两个节点，如果一个在画面中占用 500 像素、另一个只有 5 像素，它们需要的 LOD 级别不同。屏幕空间误差更接近用户实际看到的效果。为了保证加载过程中不出现空洞，如果可见子节点还不能完整覆盖，就保留父节点作为 fallback。

---

## 9. 点云加载与 HTTP Range

### 9.1 Potree 数据组成

系统只接受 Potree 2.0 数据集，必须包含：

```text
metadata.json
hierarchy.bin
octree.bin
```

`metadata.json` 保存点数、编码、层级、包围盒、scale 和 offset；另外两个二进制文件保存层级索引和点数据。

### 9.2 点云入库流程

```text
1. 上传文件夹或 ZIP
2. 在输入目录和最多三层子目录内寻找 Potree 根目录
3. 验证三个核心文件存在且非空
4. 解析 metadata.json
5. 验证 version == 2.0
6. 复制三个文件到 storage/pointclouds/{storageKey}
7. 将数据集元数据写入 point_cloud_model_info
8. 返回任务完成
```

数据库不保存每个点云节点的文件记录，因为 Potree 自己已经有层级索引格式；服务端只保存数据集定位信息和基本统计字段。

### 9.3 Range 读取

浏览器和 Potree 在加载点云时不会一次性读取完整 `hierarchy.bin` 或 `octree.bin`，而是发送：

```http
Range: bytes=0-8388607
```

服务端：

1. 解析 Range。
2. 校验起止位置。
3. 使用 `FileChannel.position(start)` 定位。
4. 以 1 MB 缓冲区循环读取。
5. 返回 `206 Partial Content`。

响应关键头：

```http
Accept-Ranges: bytes
Content-Range: bytes start-end/total
Content-Length: ...
Cache-Control: public, max-age=86400, immutable
```

代码还限制单次默认范围块约为 8 MB，避免一次异常请求读取过大的区间。

### 9.4 特殊兼容处理

`CorsConfig` 做了一个不太显眼但很关键的兼容：

- Potree 2.0 某些 Range 请求可能携带 `multipart/byteranges` 的 Content-Type。
- Spring MVC 可能把它误判成 multipart 表单，从而在真正进入文件控制器之前触发 multipart 解析。
- 代码通过 `HttpServletRequestWrapper` 把这类 GET 请求的 Content-Type 暂时置空，让请求继续进入文件流式读取逻辑。

这是一个典型的“协议语义正确，但框架默认解析路径不适用”的问题。面试时可以把它作为排查线上兼容问题的例子。

### 9.5 点云颜色控制

`frontendcg/src/utils/pointCloudColor.js` 没有重写 Potree 的点云加载或 LOD，而是通过 Three.js `onBeforeCompile` 修改 Shader：

- 保留 Potree 原有节点加载和数据解码。
- 在颜色分支增加 RGB / 单色模式。
- 增加亮度、对比度和 Gamma uniform。
- 参数变化时只更新 uniform，不重复编译 Shader。
- 生成自定义 program cache key，避免与原始材质错误共享程序。
- 释放时恢复原来的 `onBeforeCompile` 和 cache key。

这个设计的优点是改动面小，只扩展渲染阶段，不破坏 Potree 核心逻辑。

---

## 10. 高斯场景入库与渲染

### 10.1 支持的文件

系统支持：

- 一个 RAD 主体文件。
- 可选的同目录 `environment.ply` 天空高斯。

每次上传必须：

- 只包含一个 RAD 主体。
- 最多一个天空 PLY。
- 天空 PLY 必须和 RAD 在同一目录。
- 不接受其他原始 PLY。

### 10.2 为什么要自己校验 RAD

高斯文件是二进制格式，简单检查扩展名不够。`GaussianFileValidator` 会读取文件头、索引和每个 chunk 的压缩属性，检查：

- 文件 magic：`RAD0`、`RADC`。
- RAD 版本和 LOD 树标志。
- 当前支持 `SH0`。
- chunk 大小和数量。
- chunk 的 offset 是否连续。
- chunk 中的属性是否完整。
- 压缩后的长度和解压后的长度是否匹配。
- center 坐标是否为有限浮点数。
- child count、child start 是否越界或形成重复引用。
- LOD 边关系是否完整。

验证器使用有限大小的缓冲区读取，注释明确说明不会按整个场景大小分配内存。

### 10.3 高斯入库流程

```text
1. 上传文件夹或 ZIP 到 temp/gaussians
2. 后台单线程队列执行
3. 解压 ZIP，并安全检查相对路径
4. 查找唯一 RAD 和可选 environment.ply
5. 分块校验 RAD
6. 校验天空 PLY
7. 计算主文件和天空文件 SHA-256
8. contentKey = mainHash + ":" + skyHash
9. 如果 contentKey 已存在，直接返回已存在
10. 写入 staging 目录
11. 写入 scene.rad、environment.ply、verification.json
12. 将 staging 目录移动为正式 UUID 目录
13. 事务写入 gaussian_model 和 gaussian_asset
14. 任务成功
```

### 10.4 为什么使用 staging 目录

如果先写数据库再复制文件，可能出现数据库记录存在但文件不完整；如果先直接写正式目录，校验失败时可能留下半成品。

当前策略：

```text
temp upload
    -> .staging-{uuid}
    -> 校验和复制完成
    -> move 到正式 {uuid}
    -> 数据库事务提交
```

失败时删除 staging 目录。删除已入库场景时先把正式目录移动到 `.deleted-{uuid}`，数据库删除成功后再清理；数据库失败则把目录移回去。

这体现了文件系统和数据库之间没有天然分布式事务，因此需要通过：

- staging。
- 移动而不是直接删除。
- 数据库提交后的清理。
- 哈希去重。

来降低不一致风险。

### 10.5 高斯文件传输

高斯控制器支持：

- `HEAD`。
- 单区间 `Range`。
- `ETag`。
- `If-Range`。
- `206 Partial Content`。
- `Cache-Control: immutable`。

前端高斯页面和 iframe viewer 通过消息通道通信：

```text
父页面：
  选择场景、天空开关、质量、背景、漫游速度

iframe viewer：
  实际加载 scene.rad / environment.ply 并执行渲染

postMessage channel:
  tiantan-gaussian
```

把 viewer 放在 iframe 中，可以把高斯运行时与 Vue 页面生命周期、Three.js 版本和 CSS 环境隔离开。

---

## 11. 设计图入库与预览

### 11.1 入库限制

设计图接口支持一次最多 20 张图片，每张：

- 只允许 PNG、JPG、JPEG。
- 不能超过 20 MB。
- 像素总量不能超过 4000 万。
- 后端读取真实文件格式，防止只改扩展名绕过检查。

### 11.2 处理流程

```text
1. 接收 MultipartFile
2. 规范化原始文件名
3. 流式复制到 UUID 临时目录
4. 同时计算 SHA-256
5. 按哈希检查重复
6. ImageIO 读取真实格式和宽高
7. 生成最大约 360 像素的 thumbnail.png
8. 事务保存 design_image
9. 返回 IMPORTED / EXISTS / FAILED
```

图片缩略图生成时使用 ImageIO 和双三次插值，前端列表优先加载缩略图，点击预览时再加载原图。

### 11.3 预览交互

`DesignPage.vue` 支持：

- 图纸搜索。
- 缩略图列表。
- 适应窗口。
- 原始尺寸。
- 滚轮缩放。
- 拖拽平移。
- 双击复位。
- 全屏。

这类交互不需要把图像数据读入 Vue 状态，只需要维护：

```text
selectedImage
zoom
pan
dragging
```

图片内容由浏览器原生 `<img>` 加载。

---

## 12. 异步任务模型

### 12.1 为什么需要异步

模型、点云和高斯的入库包含：

- 大文件上传。
- ZIP 解压。
- 目录扫描。
- 二进制校验。
- 文件复制。
- 数据库批量写入。

如果 HTTP 请求同步等待，用户会看到长时间无响应，Gateway 连接也会被占用。

### 12.2 当前实现

`IngestionTaskService` 负责：

- 创建任务记录。
- 更新状态。
- 更新消息。
- 更新总数。
- 更新已处理数量。
- 查询任务。

当前使用 JVM 内部线程池执行：

- 通用入库任务使用 `Executors.newCachedThreadPool()`。
- 高斯任务使用单线程、容量为 16 的队列。

前端管理页面使用 XHR 上传进度监听，上传完成后每 2 秒轮询任务状态。

### 12.3 当前实现的边界

这是一个单机进程内任务队列，不是分布式任务系统。服务重启后：

- JVM 内存中的任务执行上下文会丢失。
- 数据库任务记录仍然存在，但不会自动恢复执行。

如果要生产级增强，可以引入：

- Redis Stream、RabbitMQ、Kafka 或专用任务表。
- 任务租约和 worker 心跳。
- 重试次数和死信状态。
- 服务重启后的任务恢复。
- 分布式锁防止重复入库。

面试时要主动说明：

> 当前项目的目标是单机部署和功能闭环，任务执行采用进程内线程池；如果扩展到多实例部署，我会把异步任务抽到消息队列或持久化 worker，并补充分布式幂等和重试机制。

---

## 13. 数据一致性与删除策略

### 13.1 删除模型

删除模型时：

1. 查询模型关联的八叉树、节点和文件。
2. 收集待删除文件路径。
3. 将模型关联的有效病害标记为 `DELETED`。
4. 删除 `node_file`。
5. 删除 `octree_node`。
6. 删除 `octree_info`。
7. 删除 `model_info`。
8. 数据库事务提交后，再删除磁盘文件和空目录。

如果数据库事务失败，磁盘文件还保留，避免出现数据库回滚但文件已丢失。

### 13.2 删除点云

点云删除：

1. 删除 `point_cloud_model_info`。
2. 提交事务后删除点云目录。

### 13.3 删除高斯和设计图

高斯使用目录移动策略：

```text
正式目录 -> .deleted-{uuid}
数据库删除
成功 -> 删除 .deleted-{uuid}
失败 -> 移回正式目录
```

设计图则先提交数据库删除，再清理该图片 UUID 目录。文件路径都会经过根目录约束和 UUID 格式校验，避免路径穿越。

### 13.4 路径安全

ZIP 解压和文件访问都对路径做规范化：

- 拒绝绝对路径。
- 拒绝 `..`。
- 拒绝盘符。
- 拒绝控制字符和 Windows 保留设备名。
- 解析后要求目标路径仍然位于目标根目录下。
- 文件读取使用 `normalize()` 和 `startsWith(root)`。

这一点在面试中可以归类为：

> 大文件系统最容易被忽略的不是 SQL，而是 ZIP Slip、路径穿越、软链接逃逸和临时目录清理边界。

当前代码已经做了路径规范化和根目录检查；如果继续增强，还可以对软链接、文件系统权限、上传者权限和病毒扫描做更严格处理。

---

## 14. 统计系统设计

### 14.1 为什么使用 JdbcTemplate 聚合

统计接口并不需要把完整实体图加载到 JVM。`StatisticsService` 使用 `JdbcTemplate` 直接做数据库聚合：

- `COUNT(*)`
- `SUM(file_size)`
- 分类分组
- 状态分组
- 时间趋势

这样可以避免：

- 加载大量实体。
- 触发懒加载。
- 遍历所有文件。
- 扫描 RAD、PLY、点云二进制内容。

### 14.2 一致性

统计方法使用：

```java
@Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
```

一次统计请求内的多个聚合查询尽量基于同一个一致性快照，避免前后查询看到完全不同的数据状态。

### 14.3 高斯统计的注意点

高斯主场景和天空资产分开统计：

- 主场景数量按 `gaussian_model` 统计。
- 天空文件容量从 `gaussian_asset` 的 `SKY` 角色统计。
- 不把天空重复算作新的场景。
- 主体高斯数量和包含 LOD 的总数量分开返回。

如果直接把 `MAIN` 和 `SKY` join 后求和，可能因为一对多关系造成重复累计。代码通过分开聚合规避了这个问题。

### 14.4 趋势图

统计接口只允许：

```text
7、30、90 天
```

趋势按 `Asia/Shanghai` 生成日期桶，并为没有数据的日期补零。这样前端不会因为某天没有数据而出现断裂。

---

## 15. 前端页面结构

```text
frontendcg/src/
├── main.js
├── App.vue
├── pages/
│   ├── HomePage.vue
│   ├── ModelPage.vue
│   ├── PointCloudPage.vue
│   ├── GaussianPage.vue
│   ├── DesignPage.vue
│   ├── ManagePage.vue
│   ├── StatsPage.vue
│   └── PlaceholderPage.vue
├── components/
│   ├── IconMark.vue
│   └── AltarIllustration.vue
├── utils/
│   └── pointCloudColor.js
├── styles/
│   └── base.css
└── assets/
    └── modelLOD/
```

当前前端以页面级组件为主，没有引入 Pinia 等全局状态库。页面状态主要通过 Vue Composition API 管理：

- `ref`
- `reactive`
- `computed`
- `watch`
- `onMounted`
- `onBeforeUnmount`

这对于当前页面规模是可维护的，但如果后续需要跨页面共享登录、资产缓存、任务状态和用户偏好，适合再引入 Pinia 或抽象 API/store 层。

### 页面职责

| 页面 | 主要功能 |
|---|---|
| `HomePage.vue` | 首页导航、统计摘要和功能入口 |
| `ModelPage.vue` | Three.js 模型查看、LOD、病害高亮和视图控制 |
| `PointCloudPage.vue` | Potree 点云加载、相机、点预算、EDL、颜色控制 |
| `GaussianPage.vue` | 高斯场景列表、iframe viewer、天空、质量和漫游控制 |
| `DesignPage.vue` | 设计图列表、上传、搜索、缩放和全屏 |
| `ManagePage.vue` | 四类资产上传、删除、任务进度和汇总 |
| `StatsPage.vue` | 统计快照、趋势、任务和容量 |

---

## 16. API 速查

### 16.1 模型和任务

```text
POST /api/data/models/ingest?dataPath=...
POST /api/data/models/upload-folder
POST /api/data/models/upload-archive
GET  /api/data/models/list
GET  /api/data/models/{id}/octrees
GET  /api/data/octree/{octreeId}/nodes
GET  /api/data/files/{octreeId}/{nodeCode}/{fileName}
GET  /api/data/files/{octreeId}/{nodeCode}/{fileName}/url
DELETE /api/data/models/{id}
DELETE /api/data/models/clear
GET  /api/data/tasks/{taskId}
GET  /api/data/tasks/latest?category=...
```

### 16.2 点云

```text
POST /api/data/point-clouds/ingest?dataPath=...
POST /api/data/point-clouds/upload-folder
POST /api/data/point-clouds/upload-archive
GET  /api/data/point-clouds/list
GET  /api/data/point-clouds/{id}/dataset
GET  /api/data/point-clouds/{id}/files/metadata.json
GET  /api/data/point-clouds/{id}/files/hierarchy.bin
GET  /api/data/point-clouds/{id}/files/octree.bin
DELETE /api/data/point-clouds/{id}
DELETE /api/data/point-clouds/clear
```

三个点云文件接口支持 `Range`。

### 16.3 高斯

```text
GET  /api/data/gaussians/list
GET  /api/data/gaussians/{id}
POST /api/data/gaussians/upload-folder
POST /api/data/gaussians/upload-archive
GET  /api/data/gaussians/{id}/files/scene.rad
GET  /api/data/gaussians/{id}/files/environment.ply
DELETE /api/data/gaussians/{id}
```

高斯文件接口支持 `HEAD`、`Range`、`ETag`。

### 16.4 设计图

```text
GET    /api/data/design-images/list
POST   /api/data/design-images/upload
GET    /api/data/design-images/{id}/content
GET    /api/data/design-images/{id}/thumbnail
DELETE /api/data/design-images/{id}
```

### 16.5 病害与统计

```text
GET    /api/data/diseases?modelId=...
GET    /api/data/diseases/{id}
POST   /api/data/diseases
PUT    /api/data/diseases/{id}
DELETE /api/data/diseases/{id}

GET /api/data/statistics?days=7|30|90

WS /api/scheduling/ws
```

---

## 17. 配置与部署

### 17.1 开发环境

建议：

- JDK 17+
- Maven 3.8+
- Node.js 20+
- pnpm
- MySQL 8

启动后端：

```powershell
mvn -f backend\data-service\pom.xml spring-boot:run
mvn -f backend\scheduling-service\pom.xml spring-boot:run
mvn -f backend\gateway-service\pom.xml spring-boot:run
```

启动前端：

```powershell
cd frontendcg
pnpm install
pnpm dev
```

### 17.2 默认目录

开发环境默认：

```text
D:\TiantanData
├── models
├── pointclouds
├── gaussians
└── design-images

D:\TiantanTemp
├── gateway
├── data-service
└── gaussians
```

生产环境示例：

```text
/epfs/TianTanSystem/
├── app/
├── frontend/dist/
├── data/
│   ├── models/
│   ├── pointclouds/
│   ├── gaussians/
│   └── design-images/
├── tmp/
└── logs/
```

### 17.3 关键环境变量

```text
SPRING_PROFILES_ACTIVE=prod
SPRING_DATASOURCE_URL=...
SPRING_DATASOURCE_USERNAME=...
SPRING_DATASOURCE_PASSWORD=...

TIANTAN_STORAGE_ROOT=...
TIANTAN_STORAGE_TEMP=...
TIANTAN_DATA_SERVICE_PORT=8081
TIANTAN_SCHEDULING_PORT=8083
TIANTAN_GATEWAY_PORT=8080
TIANTAN_DATA_SERVICE_URL=http://127.0.0.1:8081
TIANTAN_SCHEDULING_SERVICE_URL=http://127.0.0.1:8083
TIANTAN_MAX_UPLOAD_SIZE=20GB
TIANTAN_MAX_REQUEST_SIZE=20GB
```

### 17.4 前端打包和 Gateway 静态资源

当前部署文档采用：

```powershell
pnpm --dir frontendcg build
mvn -f backend/pom.xml clean package -DskipTests
```

然后把 `frontendcg/dist` 的内容复制到：

```text
backend/gateway-service/src/main/resources/static/
```

再重新打包 Gateway，使前端静态资源进入 Gateway JAR。

### 17.5 当前工作区的构建资源风险

当前 `frontendcg/src/assets/modelLOD/build` 在工作区存在，并被 `ModelPage.vue` 直接导入：

```javascript
import { LODScene, Viewer, modelLod }
  from '../assets/modelLOD/build/fullStackLodControl.js'
```

但根目录 `.gitignore` 中有通用规则：

```text
build/
```

因此这个目录当前未被 Git 跟踪。当前工作区执行 `pnpm build` 可以通过，但全新克隆仓库后，如果没有额外生成或复制该目录，模型页面构建会缺少运行时模块。

面试时可以诚实说明：

> 当前项目已经把高斯 viewer 的 vendor 资源随前端保存，但模型 LOD 运行时目录仍然属于本地构建资源，后续应明确它的来源：要么把必要的 `modelLOD/build` 产物纳入版本管理，要么改成可复现的源码构建流程，并在 CI 中执行构建验证。

这是一个值得后续修复的工程化问题，不影响理解当前系统的架构设计。

---

## 18. 已实现的工程质量措施

### 18.1 大文件和内存控制

- Gateway multipart 内存阈值设置为 1 MB，超出内容落盘。
- 上传文件通过临时目录传递。
- ZIP 流式解压。
- 高斯 RAD 分块读取。
- 点云和高斯支持 Range。
- 数据服务文件输出使用 `FileChannel` 或流式复制。
- 模型入库避免把整个目录树放在一个大事务中。

### 18.2 去重和幂等

- 设计图基于 SHA-256 内容哈希去重。
- 高斯基于 `mainHash:skyHash` 形成内容键去重。
- 模型和点云按名称/分类检查重复。
- 高斯资产按场景角色建立唯一约束。

### 18.3 安全边界

- ZIP 路径规范化。
- 拒绝绝对路径和 `..`。
- 存储根目录约束。
- 文件读取检查 `normalize()` 后的路径前缀。
- 文件名和场景名长度限制。
- 图片真实格式检查，而不是只看扩展名。
- 高斯二进制结构和坐标合法性检查。
- 返回文件时增加 `X-Content-Type-Options: nosniff`。

### 18.4 缓存

- 模型节点文件元数据缓存。
- 调度服务缓存不可变八叉树结构。
- 静态/不可变资产返回 `Cache-Control`。
- 高斯文件使用 SHA-256 作为 ETag。

### 18.5 失败清理

- 入库失败删除临时目录。
- 文件和数据库删除使用提交后清理。
- 高斯使用 staging/retired 目录降低跨存储一致性风险。
- 点云删除根据数据库中保存的根路径清理对应数据集。

---

## 19. 当前系统的不足与改进方向

面试中不要只讲优点。能够说清楚边界，通常比堆砌技术名词更有说服力。

### 19.1 任务队列仍是进程内

问题：

- 服务重启可能丢失正在执行的任务。
- 多实例部署时任务状态和执行权不统一。

改进：

- 使用 Redis、RabbitMQ 或 Kafka。
- 增加 worker 心跳、租约、重试和死信。
- 任务状态从数据库恢复。

### 19.2 服务发现和鉴权较简单

当前使用固定 URL：

```text
http://127.0.0.1:8081
http://127.0.0.1:8083
```

生产部署可以继续使用固定内网地址，但多实例环境可引入：

- 服务注册发现。
- 配置中心。
- Gateway 鉴权。
- JWT/OAuth2。
- 基于角色的资产权限。

### 19.3 CORS 当前较宽松

Gateway 配置允许 `allowedOrigins: "*"`, 调度 WebSocket 也允许所有来源。内网演示环境可以接受，正式环境应：

- 限制前端域名。
- 增加身份认证。
- 限制 WebSocket 来源。
- 对上传、删除和管理操作做权限校验。

### 19.4 文件存储还不是对象存储

当前文件直接落本地磁盘。优点是实现简单、延迟低，缺点是：

- 单机磁盘故障影响数据。
- 横向扩展时共享文件系统复杂。
- 备份需要额外做文件级同步。

后续可抽象 `AssetStorage` 接口，支持：

```text
LocalFileStorage
S3Storage
MinIOStorage
```

数据库只保存对象 key，不暴露真实路径。

### 19.5 统计查询需要索引和分页意识

当前统计直接做聚合，数据量扩大后需要：

- 给外键、状态、时间字段加索引。
- 对资产列表分页。
- 对趋势统计做物化快照或离线聚合。
- 避免频繁全表聚合。

### 19.6 LOD 缓存失效

调度服务假设八叉树不可变并永久缓存。如果后台删除或替换模型，需要：

- 按模型/八叉树版本生成缓存 key。
- 删除模型时通知调度服务清理缓存。
- 设定缓存容量和淘汰策略。

### 19.7 前端测试和 CI 还可以加强

当前 `frontendcg` 有生产构建，但没有独立的前端测试命令。后续可以补：

- Vue 组件测试。
- API mock 测试。
- Playwright 浏览器测试。
- WebSocket 调度协议测试。
- 点云 Range 请求集成测试。
- GitHub Actions：前端 build、后端 test、依赖审计和 clean clone 构建。

---

## 20. 面试高频问题与回答思路

### Q1：为什么不把模型文件放数据库？

答：

> 模型、点云、RAD 和 PLY 都是大文件，数据库适合保存元数据和关系，不适合承担大量静态二进制内容的频繁区间读取。当前数据库保存模型、节点、文件、大小、包围盒、哈希和相对路径，实际内容在文件系统中，通过流式和 Range 读取。这样数据库查询轻，文件也方便通过缓存、Nginx 或对象存储分发。

### Q2：LOD 是怎么做的？

答：

> 模型按八叉树组织，前端把相机位置、FOV、视口高度和六个视锥体平面通过 WebSocket 发给调度服务。调度服务先做 AABB 视锥体裁剪，再根据节点包围盒投影到屏幕上的像素尺寸判断是否继续向子节点细化。当前阈值是 180 像素。如果子节点没有完整准备好，会保留父节点做覆盖兜底。八叉树结构第一次从数据服务加载后会缓存在调度服务中。

### Q3：为什么使用 WebSocket，而不是普通 HTTP？

答：

> 相机变化是连续的，模型查看过程中会频繁触发可见性更新。WebSocket 可以复用连接，减少重复握手和请求开销，更适合实时推送场景。前端还做了 90ms 防抖和单请求串行控制，避免高频相机变化产生请求堆积。

### Q4：怎么避免大文件上传造成 OOM？

答：

> Gateway 的 multipart 内存阈值是 1 MB，超出内容落盘；上传文件进入临时目录；ZIP 采用流式解压；高斯校验按 chunk 读取；点云和高斯下载支持 Range；模型入库也避免一个大事务把全部实体加载进持久化上下文。

### Q5：文件系统和数据库如何保证一致性？

答：

> 两者不是一个天然的分布式事务，所以采用顺序和补偿策略。写入时先进入临时或 staging 目录，校验和复制完成后再进入正式目录，然后提交数据库记录。删除时先完成数据库事务，使用 afterCommit 清理文件；高斯删除还会先把正式目录移动到 retired 目录，数据库失败可以移回。失败路径会清理临时目录。

### Q6：高斯文件校验做了什么？

答：

> 不只校验扩展名。RAD 校验 magic、版本、LOD 树、chunk 索引、压缩属性、坐标有限性、子节点引用和整体边关系；天空 PLY 校验二进制小端格式、必要属性、数量、文件长度和坐标。校验过程中只读取有限块，不按整文件分配内存。

### Q7：为什么高斯 viewer 放 iframe？

答：

> 高斯渲染器依赖独立版本的 Three.js 和 Spark runtime。iframe 可以隔离模块依赖、渲染器生命周期和页面 CSS，同时父页面只通过受控的 `postMessage` 发送场景、天空、质量、背景和速度参数。

### Q8：统计为什么不用 JPA 查所有实体再计算？

答：

> 统计是聚合问题，使用 JdbcTemplate 直接执行 COUNT、SUM、GROUP BY，避免加载完整实体图和扫描文件系统。统计事务使用只读和 Repeatable Read，尽量保证一次快照内多个指标一致。

### Q9：如果要支持多实例部署，最先改什么？

答：

> 第一是异步任务，从进程内线程池改成持久化消息队列或带租约的 worker；第二是文件存储，从本地磁盘抽象到共享文件系统或对象存储；第三是调度服务缓存失效和实例间一致性；第四是 Gateway 鉴权、限流和服务发现。数据库和文件系统不能继续假设只存在一个 JVM 实例。

### Q10：当前项目你认为最需要改进什么？

答：

> 当前前端模型页面依赖本地 `modelLOD/build` 运行时资源，而通用 Git 忽略规则会忽略 build 目录，clean clone 的可复现构建需要补齐。其次是进程内异步队列不具备重启恢复能力。我的优先级会是先补 CI 的 clean clone 构建检查，再处理任务队列持久化和对象存储抽象。

---

## 21. 面试演示顺序

建议现场按以下顺序演示，避免一上来陷入代码细节：

1. 打开首页：说明系统不是单页面 demo，而是多类型数字资产入口。
2. 打开模型页面：展示模型列表、相机、节点加载和 LOD。
3. 打开点云页面：说明 Potree 2.0、Range 和点预算。
4. 打开高斯页面：说明独立 viewer、RAD/PLY 和 iframe 通信。
5. 打开设计图页面：展示缩略图、原图、缩放和上传。
6. 打开数据管理：展示上传 ZIP/文件夹和异步任务进度。
7. 打开统计页面：说明数据库聚合、分类容量和时间趋势。
8. 最后再打开代码：按 Gateway、Data Service、Scheduling Service 顺序讲核心实现。

代码讲解推荐顺序：

```text
backend/pom.xml
  -> gateway application.yml
  -> ModelDataController
  -> DataIngestionService
  -> IngestionTaskService
  -> ModelPage.vue
  -> LodWebSocketHandler
  -> GaussianFileValidator
  -> StatisticsService
```

---

## 22. 项目文件导航

### 后端入口

```text
backend/gateway-service/src/main/java/.../GatewayApplication.java
backend/data-service/src/main/java/.../ModelDataApplication.java
backend/scheduling-service/src/main/java/.../SchedulingApplication.java
```

### 网关配置

```text
backend/gateway-service/src/main/resources/application.yml
backend/gateway-service/src/main/resources/application-prod.yml
```

### 数据服务核心

```text
backend/data-service/src/main/java/.../controller/ModelDataController.java
backend/data-service/src/main/java/.../service/DataIngestionService.java
backend/data-service/src/main/java/.../service/IngestionTaskService.java
backend/data-service/src/main/java/.../service/GaussianService.java
backend/data-service/src/main/java/.../service/GaussianFileValidator.java
backend/data-service/src/main/java/.../service/DesignImageService.java
backend/data-service/src/main/java/.../service/StatisticsService.java
```

### LOD 调度

```text
backend/scheduling-service/src/main/java/.../client/ModelDataClient.java
backend/scheduling-service/src/main/java/.../config/WebSocketConfig.java
backend/scheduling-service/src/main/java/.../websocket/LodWebSocketHandler.java
```

### 前端核心

```text
frontendcg/src/main.js
frontendcg/src/pages/ModelPage.vue
frontendcg/src/pages/PointCloudPage.vue
frontendcg/src/pages/GaussianPage.vue
frontendcg/src/pages/DesignPage.vue
frontendcg/src/pages/ManagePage.vue
frontendcg/src/pages/StatsPage.vue
frontendcg/src/utils/pointCloudColor.js
frontendcg/public/gaussian-viewer/
```

---

## 23. 最后记忆版

如果面试前只剩几分钟，记住下面这段：

> TianTan 是一个 Vue 3 + Three.js + Spring Boot 的三维数字遗产系统，支持模型、点云、高斯、设计图和病害标注。后端分为 Gateway、Data Service 和 Scheduling Service。Data Service 负责数据库元数据、文件入库、校验、统计和资产生命周期；大文件不放数据库，而是保存到文件系统，数据库只保存相对路径和索引。模型按八叉树入库，前端通过 WebSocket 发送相机位置、视锥体、FOV 和视口大小，调度服务做 AABB 裁剪和屏幕空间像素阈值细化，返回可见节点。点云使用 Potree 2.0，通过 HTTP Range 按需读取二进制；高斯文件按 chunk 校验、SHA-256 去重，并使用 staging 目录保证文件和数据库的一致性。系统当前适合单机部署，后续重点可以演进到持久化任务队列、对象存储、多实例调度缓存和更完整的 CI。

