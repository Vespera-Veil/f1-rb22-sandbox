# F1 RB22 Aero & Strategy Sandbox

视觉优先的本地 F1 工程工作台，以 **2026 Oracle Red Bull Racing RB22（Max Verstappen #3）** vs **Charles Leclerc（#16）** 为核心视觉与博弈对象，融合三大联动模块：

1. **RB22 3D Wind Tunnel（3D 混合风洞）**
   - 程序化构建 2026 RB22 高光蓝黑 + 提花暗纹 + 复古白框 + Ford Powertrains + #3 号车身（`MeshPhysicalMaterial` clearcoat 清漆质感 + 灯光棚 HDRI 环境反射 + UnrealBloom 后处理）。
   - **2026 主动空气动力学（Active Aero）**：一键切换 `CORNER（高下压力 Z-Mode）` / `STRAIGHT（低阻 X-Mode）`，前后翼多段翼片同步开合，并联动 56 条 3D 发光流线带、5,000 个涡流粒子与中轴线压力云图切片。
   - 碳陶刹车盘热发光、Pirelli 红/黄/白胎壁颜色与磨损同步、4 组预设机位、支持拖入外部 `.glb` 模型热替换。

2. **GPU 2D LBM Aero Lab（真物理 D2Q9 格子玻尔兹曼风洞实验室）**
   - WebGL2 MRT 浮点 Ping-Pong 计算管线（`448 × 192` 网格、每帧 6 子步、Zou-He 入口、半步反弹边界、移动地面效应与动态障碍物无 NaN 恢复）。
   - 可拖放/旋转/缩放参数化气动组件（NACA 4 位翼型、主动双层翼片、Gurney 襟翼、文丘里扩散器、经典卡门涡街圆柱），并附带自由画笔涂抹层。
   - 4 组一键预设（含 **RB22 整车侧视剖面**）、4 种着色通道（涡量+烟带 / 流速 / 压差 $\Delta P$ / 纯烟雾），实时估算 $C_L$ / $C_D$ / 升阻比 $L/D$ 与火花线。

3. **Pit Wall Strategy Sandbox（VER #3 vs LEC #16 策略沙盒）**
   - FastAPI + **FastF1 v3.10+** 实时拉取并本地缓存任意年份分站遥测与圈速，内置 **铃鹿 2026（立体 8 字立交）** 与 **巴林 2026** 零延迟快照。
   - 燃油修正后的软/中/硬胎衰减曲线拟合（`scipy.optimize.curve_fit`），以及向量化 NumPy **5,000 次蒙特卡洛仿真**（安全车/VSC 触发概率、进站亏损折扣、脏空气惩罚、1 停/2 停配方与进站圈数博弈）。
   - 3D 发光海拔赛道回放（VER #3 / LEC #16 / 策略幽灵车）+ ECharts 胜率与完赛差距直方图 + **9×9 Undercut/Overcut 进站窗口热力图** + **一键「送入 3D 风洞」跨模块数据联动**。

按 `H` 键可随时切换纯净影院模式（Cinema Mode）。

## 架构概览

```mermaid
flowchart LR
    subgraph Backend["Python Backend (FastAPI + FastF1)"]
        F1["FastF1 v3.10+ Cache"] --> FIT["Tire Degradation Fit (SciPy)"]
        SNAP["Bundled Snapshots (Suzuka / Bahrain)"] --> MC["5,000-Run Monte Carlo (NumPy)"]
        FIT --> MC
    end
    subgraph Frontend["React + TypeScript + Three.js"]
        STORE["Zustand Store (AeroLink Sync)"]
        WT["3D RB22 Wind Tunnel (WebGL2 + Bloom)"]
        LBM["2D D2Q9 LBM Solver (WebGL2 MRT)"]
        TRK["3D Pit Wall Track + ECharts"]
        STORE <--> WT
        STORE <--> LBM
        STORE <--> TRK
    end
    MC -->|"/api/strategy/simulate"| STORE
    F1 -->|"/api/sessions/load"| STORE
```

## 快速启动

### Windows 一键启动
```powershell
.\start.ps1
```

### 手动启动

**1. 后端（可选；未启动时前端自动切换内置 `LOCAL ENGINE` 兜底）**
```powershell
python -m venv backend\.venv
backend\.venv\Scripts\pip install -r backend\requirements.txt
cd backend
.\.venv\Scripts\python -m uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload
```

**2. 前端**
```powershell
cd frontend
npm install
npm run dev
```

打开 `http://localhost:5173`（推荐 Chrome / Edge 桌面端以获得最佳 WebGL2 性能）。

## 测试与构建

```powershell
# 后端单元测试
backend\.venv\Scripts\pytest backend\tests -v

# 前端类型检查与生产构建
cd frontend
npx tsc --noEmit
npm run build
```

## 视觉参考与说明
- 2026 红牛赛车正式底盘代号为 **RB22**（Red Bull Ford Powertrains 时代，高光蓝黑提花涂装 + 复古白框 + 前后双主动翼片，Max Verstappen 车号 **#3**）。
- 本项目为非官方个人技术可视化原型，内置快照为面向真实赛道几何与节奏特征的模拟遥测数据；安装并启动后端后可通过 FastF1 拉取官方历史分站公开遥测数据。
