# Bot Studio AI Game Arena (Ep.01)

> **100% 实机引擎真跑 · 零剧本 · 源码 / 思维链 / Token 账单全量开源可复现**  
> **Real-Engine, Zero-Script AI Game Arena — Full 10-Model Bot Source Code, 520+ Dou Di Zhu CoT Logs & Interactive Spectator**

[![Live Spectator](https://img.shields.io/badge/Live_Spectator-GitHub_Pages-0F172A?style=flat-square)](https://harzva.github.io/botstudio-game-arena/)
[![License: MIT](https://img.shields.io/badge/License-MIT-2563EB?style=flat-square)](./LICENSE)
[![Prompt Hash](https://img.shields.io/badge/Tank_Prompt_SHA256-c977c191b0bb-10B981?style=flat-square)](./audit/tank/prompt.json)
[![Audit Calls](https://img.shields.io/badge/DDZ_Real_API_Calls-520_Calls_%7C_590,009_Tokens-F59E0B?style=flat-square)](./audit/token_ledger.json)

---

## 在线交互式观战与全量审计台 · Live Interactive Spectator & Audit Console

- **在线实机观战台（GitHub Pages，实时可用）**：**[https://harzva.github.io/botstudio-game-arena/](https://harzva.github.io/botstudio-game-arena/)**
  - 实时重播全部 **10 模型坦克大乱斗 / 1v1 Bo5 / 1 打 10 无双 / 9 场车轮擂台赛** 与 **21 局斗地主复式赛**；
  - 支持极简黑白视图与经典《坦克大战》红砖皮肤实时切换、单步暂停、AI 几何折射与通透世界视角、DouZero 胜率曲线与真实思维链逐手核验；
  - 内置「算力与供应商账单」与「公开调用与推理日志」核验页，所有回放均附带确定性 `SHA-256` 校验码。
- **关于 `harzva.online`**：`harzva.online` 主域目前由独立服务器 Nginx 托管个人主页（`/portfolio/`），本仓库 `docs/` 目录提供 100% 离线自包含静态产物，当前已在 **[https://harzva.github.io/botstudio-game-arena/](https://harzva.github.io/botstudio-game-arena/)** 公开上线，后续亦可直接反向代理或挂载至 `harzva.online/arena/`（或子域名 `arena.harzva.online`）。

---

## 核心战果总览 · Benchmark Highlights

### 赛道 A：AI 坦克大乱斗（Code-as-Policy · 10 家顶级大模型）

10 个主流大模型在**完全相同的 Prompt**（[`audit/tank/prompt.json`](./audit/tank/prompt.json)，`SHA-256: c977c191b0bb8ab834ffdbfedc86154738c1f2b0e8aa1fee1ce921f52cae48c7`）下独立生成纯 JavaScript `bot.js`，在 60fps 确定性弹射物理引擎 + 隔离沙盒中展开 4 种赛制真跑对决（零人工改代码）：

| 赛制 | 确定性结果与高光实据 | 确定性回放 SHA-256（前 12 位） |
| :--- | :--- | :--- |
| **10 模型大乱斗 FFA（5 局种子）** | **OpenSkill 榜首：`GPT-6.3 Astra`（1730，100% 前三，8 杀 0 自杀）**；`Kimi Pro`（1703）次席；`Claude Opus 5.5` 豪取 **3 局单局冠军**（含 Seed 01/02/04） | `ebd06f17707d`（Seed 01 高光） |
| **双神 1v1 巅峰 Bo5** | **`GPT-6.3 Astra 3 : 2 Claude Opus 5.5`**（总交火 `101.79s`；GPT-6.3 折射射击率 `87.0%`、贴弹躲避 `55` 次；Opus 5.5 轰出单发 **7 次折射绝杀**） | `02495ff1d92d` |
| **1 打 10 宗师无双** | 白甲 **`GPT-6.3 Astra` `10 / 10` 全歼黑甲十模型军团**（耗时 `64.70s`，剩余 `4/5 HP`，`7` 次反弹击杀，最高 **8 折弹绝杀**） | `e2eb0bc51a13` |
| **9 场 1v1 车轮擂台赛（KOTH）** | **`GPT-6.3 Astra` 豪取 8 连胜横扫八强**，第 9 场守擂战中被 **`Claude Opus 5.5` `23.52s` 折弹反杀，新王登基！** | `5b5c7d8eeaac`（Bout 9） |

#### 10 份真实大模型生成 `bot.js` 直链清单

| 模型 | 厂商 | 源码直链 | 行数 / 字节 | 生成模式 | 代码 SHA-256（前 12 位） |
| :--- | :--- | :--- | :---: | :---: | :---: |
| **GPT-6.3 Astra** | OpenAI | [`tank/bots/gpt-6.3-astra.mjs`](./tank/bots/gpt-6.3-astra.mjs) | 235 L / 8,124 B | `Z1-SyntaxFix` | `6b777b9fa03f` |
| **Claude Opus 5.5** | Anthropic | [`tank/bots/claude-opus-5.5.mjs`](./tank/bots/claude-opus-5.5.mjs) | 100 L / 6,031 B | `Z1-SyntaxFix` | `59a8efc14192` |
| **Gemini 4 Hydrogen** | Google | [`tank/bots/gemini-4-hydrogen.mjs`](./tank/bots/gemini-4-hydrogen.mjs) | 253 L / 11,109 B | `Z1-SyntaxFix` | `043b9fadd681` |
| **Kimi Pro** | Moonshot | [`tank/bots/kimi-pro.mjs`](./tank/bots/kimi-pro.mjs) | 165 L / 7,423 B | `Z1-SyntaxFix` | `30c7b995a79a` |
| **DeepSeek Flash** | DeepSeek | [`tank/bots/deepseek-flash.mjs`](./tank/bots/deepseek-flash.mjs) | 310 L / 10,163 B | `Z0` | `8bbadb81fab8` |
| **Qwen 4 35B-A3B** | Alibaba | [`tank/bots/qwen4-35b.mjs`](./tank/bots/qwen4-35b.mjs) | 173 L / 5,825 B | `Z0` | `2af9571a1912` |
| **GLM-5.4** | Zhipu | [`tank/bots/glm-5.4.mjs`](./tank/bots/glm-5.4.mjs) | 154 L / 6,737 B | `Z0` | `e7bc5e61e4dc` |
| **Meta Muse Ember 1.1** | Meta | [`tank/bots/muse-ember-1.1.mjs`](./tank/bots/muse-ember-1.1.mjs) | 260 L / 13,159 B | `Z0` | `f536547f259c` |
| **Xiaomi MiMo v2.6** | Xiaomi | [`tank/bots/mimo-v2.6.mjs`](./tank/bots/mimo-v2.6.mjs) | 163 L / 6,130 B | `Z0` | `d0d2080e618d` |
| **Upstage Solar Pro 4** | Upstage | [`tank/bots/solar-pro-4.mjs`](./tank/bots/solar-pro-4.mjs) | 313 L / 9,640 B | `Z0` | `724685c00492` |

---

### 赛道 B：AI 斗地主复式赛（Duplicate Deals · 8 大模型 · 520 次真实调用）

采用国际桥牌复式同牌机制（同副牌轮换地主 / 固定三炸镜像牌），全程接入 **DouZero WP/ADP 胜率裁判 + 残局 Exact Negamax 求解器**。总计完成 **21 局实机赛、520 次真实 API 调用、590,009 Tokens**（Prompt `409,888` + Completion `180,121`，`0` 次双犯规超时）。

#### 经典名场面：镜像牌 #29 第 2 手（`seed 2026121429` · `deal_29_mirror_3bombs`）思维链对照

面对**完全相同的三炸地主牌**（手握 `KKKK` 炸弹与 `QQQ` 顶三张），不同模型在 **Turn 2** 做出了天壤之别的决策，直接决定整局胜负：

| 地主模型 | Turn 2 实机出牌 | DouZero 胜率变化（`blunderDelta`） | 最终战果 | 真实思维链 / 简述摘要（摘自 `all_calls.jsonl`） |
| :--- | :--- | :---: | :---: | :--- |
| **Gemini 4 Hydrogen** | **`三带一 4QQQ`** | `50.0% → 84.8%`（`-4.5%`） | **地主胜 `+48`（3 炸 8×）** | *"QQQ 全场最大，带 4 直接甩掉最小单张且留炸弹"* — 稳守 `KKKK` 炸弹与控场权 |
| **GPT-6.3 Astra** | **`三带一 4QQQ`** | `50.0% → 84.8%`（`-4.5%`） | **地主胜 `+24`（2 炸 4×）** | *"强三带走最小单张，保留四 K 和大对控场"* — 精准保留四 K 炸弹 |
| **Qwen 4 35B-A3B** | **`飞机带单 45QQQKKK`** | `50.0% → 1.0%`（**`-88.3%`**） | **地主败 `-24`** | *"甩掉 QK 累赘，保留炸弹与 AA22 控制权"* — **严重幻觉拆毁自有 `KKKK` 炸弹，直接自断胜路！** |
| **Claude Opus 5.5** | `飞机带对 5566QQQKKK` | `50.0% → 41.6%`（`-47.7%`） | 地主败 `-24` | *"一手走十张，余牌有王 2A 控场"* — 拆 K 炸抢快，反遭农民反炸 |
| **Kimi K3.1 Pro** | `飞机带单 4JQQQKKK` | `50.0% → 31.7%`（`-57.6%`） | 地主胜 `+24` | *"顶飞难被压，保留对子与小王"* — 同样拆 K 炸但凭残局逆转 |
| **Qwen 4 Max** | `顺子 10JQKA` | `50.0% → 55.1%`（`-34.2%`） | 地主败 `-24` | *"顶顺必过，一手清掉 10JQKA 五张散牌"* — 顺子拆毁 K 炸结构 |

---

## 公开审计文件直链 · Open-Audit Artifacts

| 审计文件 | 内容说明 |
| :--- | :--- |
| [`audit/token_ledger.json`](./audit/token_ledger.json) | 全量算力、Token 消耗（`590,009` Tokens）与供应商通道明细 |
| [`audit/tank/prompt.json`](./audit/tank/prompt.json) | 坦克赛道 10 家模型统一使用的完整 System + Arena Prompt 与 `SHA-256` |
| [`audit/tank/bots_audit.json`](./audit/tank/bots_audit.json) | 10 份真实 `bot.js` 完整源码、生成延迟、代码哈希与战术标签 |
| [`audit/tank/matches_audit.json`](./audit/tank/matches_audit.json) | FFA / Bo5 / 1v10 / KOTH 全部种子筛选日志与确定性回放校验码 |
| [`audit/doudizhu/all_calls.jsonl`](./audit/doudizhu/all_calls.jsonl) | **全部 520 次真实斗地主 LLM API 调用、原生思维链（CoT）与 DouZero 逐手评估日志** |
| [`audit/doudizhu/manifest.json`](./audit/doudizhu/manifest.json) | 21 局复式赛总清单与零泄漏隐私扫描凭证 |

---

## 仓库目录结构 · Repository Layout

```text
botstudio-game-arena/
├── tank/                  # Track A: 60fps 确定性坦克引擎、隔离沙盒、10 份真实 bots/*.mjs 与单测
│   ├── src/               # physics.mjs, physics-1v1.mjs, physics-boss.mjs, sandbox.mjs, runners
│   ├── bots/              # 10 个大模型生成的未修改 *.mjs + manifest.json + code_cards.json
│   └── test/              # 确定性与沙盒测试 (node --test)
├── doudizhu/              # Track B: 复式斗地主引擎封装、DouZero 胜率裁判、隐私脱敏审计器与单测
│   ├── src/               # runner.mjs, runner-cot.mjs, douzero-oracle.py, audit-logger.mjs
│   └── test/              # 牌型、脱敏与复式赛校验测试
├── broadcast/             # 6 套统一 Canvas 2D 渲染器 + 55 张扑克 SVG + 品牌 SVG + 导演 EDL 引擎
│   ├── player/            # tank-canvas, duel-1v1-canvas, boss-1v10-canvas, gauntlet-koth-canvas, ddz-canvas
│   └── src/director.mjs   # 自动高光切镜、慢放与解说时间轴编排器
├── audit/                 # 零密钥、零本机路径的公开审计数据集 (Token 账单 / Prompt / 520 条 CoT)
└── docs/                  # GitHub Pages 纯静态交互观战与核验台（离线自包含）
```

---

## 本地复现指南 · Reproduction Guide

> 环境要求：Node.js `>= 20`（推荐 `v24+`），Python `3.10+`（仅斗地主 DouZero 胜率裁判需要）。

### 1. 复现坦克赛道引擎与 10 模型确定性单测

```bash
cd tank
npm install
npm test
```

若要重新运行某赛制（使用仓库内原版 `tank/bots/*.mjs`，无需任何 API Key）：

```bash
node src/runner.mjs            # 10 模型大乱斗 FFA
node src/run-1v1-bo5.mjs       # GPT-6.3 vs Opus 5.5 1v1 Bo5
node src/run-boss-1v10.mjs     # 1 打 10 宗师无双
node src/run-gauntlet-koth.mjs # 9 场车轮擂台赛
```

### 2. 复现斗地主复式赛与 DouZero 胜率裁判

```bash
cd doudizhu
npm install
# 指向 Bot Studio 的纯 CommonJS doudizhu/1 engine.cjs：
export BOTSTUDIO_ENGINE_PATH=/path/to/bot-studio/src/game-plugin/engine.cjs
# 如需实调兼容 OpenAI 协议的网关：
export MAGPIE_BASE_URL=http://127.0.0.1:3425/v1
npm test
```

### 3. 本地启动交互式观战与审计台

```bash
python3 -m http.server 4173 --directory docs --bind 127.0.0.1
# 打开 http://127.0.0.1:4173
```

---

## English Summary

**Bot Studio AI Game Arena (Ep.01)** is a reproducible, real-engine multi-model game benchmark across two contrasting domains:

1. **Tank Battle Royale (Code-as-Policy, 10 frontier LLMs)**: All 10 models receive the exact same prompt ([`audit/tank/prompt.json`](./audit/tank/prompt.json)) and generate standalone JavaScript bots ([`tank/bots/*.mjs`](./tank/bots/)) evaluated inside a deterministic 60fps ricochet physics engine across 10-player FFA, 1v1 Bo5 (`GPT-6.3 Astra 3:2 Claude Opus 5.5`), 1v10 Boss Gauntlet (`10/10` wipeout by `GPT-6.3 Astra`), and a 9-bout King-of-the-Hill ladder (`GPT-6.3` 8-win streak ended by `Claude Opus 5.5` on Bout 9).
2. **Dou Di Zhu Duplicate Deals (Sequential Reasoning, 8 LLMs)**: 21 real matches, **520 LLM API calls**, and **590,009 tokens** evaluated turn-by-turn with **DouZero WP/ADP** plus an exact endgame Negamax oracle. Every sanitized prompt, response, and native Chain-of-Thought trace is published in [`audit/doudizhu/all_calls.jsonl`](./audit/doudizhu/all_calls.jsonl) — including Turn-2 Mirror Deal #29 where `Qwen 4 35B-A3B` hallucinated that it kept its bomb while splitting `KKKK` (`-88.3%` win-probability blunder), whereas `Gemini 4 Hydrogen` (`+48`) and `GPT-6.3 Astra` (`+24`) preserved the bomb.

Explore all replays, source code, token ledgers, and CoT logs live in your browser at **[https://harzva.github.io/botstudio-game-arena/](https://harzva.github.io/botstudio-game-arena/)**.

---

## 开源致谢 · Open-Source Attribution

- **[kwai/DouZero](https://github.com/kwai/DouZero)** (`Apache-2.0`) — Deep Monte-Carlo Dou Di Zhu oracle weights & evaluation interface used for objective turn-by-turn Win Probability (WP) and Average Difference in Points (ADP) scoring.
- **[philihp/openskill.js](https://github.com/philihp/openskill.js)** (`MIT`) — Plackett-Luce / Weng-Lin Bayesian multiplayer skill rating model used for FFA and Duplicate Deal leaderboards.
- **Bot Studio (`engine.cjs`)** — Deterministic `doudizhu/1` rule engine and card-pattern validator powering Track B.

---

## License

Released under the [MIT License](./LICENSE).
