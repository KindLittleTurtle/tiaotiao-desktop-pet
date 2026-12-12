# 跳跳公主桌面宠物

**跳跳公主独立版 1.0.4 是最后一个维护版本。** 已安装的程序仍可使用，后续功能和修复集中在[大湾鸡桌宠多形象版](https://github.com/KindLittleTurtle/dawanji-desktop-pet)。

[下载多形象版](https://github.com/KindLittleTurtle/dawanji-desktop-pet/releases/latest) · [查看迁移说明](https://github.com/KindLittleTurtle/dawanji-desktop-pet#迁移说明)

多形象版可以只显示一只桌宠。请单独安装，保留原版数据，按需重新设置 AI 和日程。原有设置不会自动迁移。

本次更新将跳跳的角色设定改为 JSON，补齐无动作回复气泡与移动后的本地台词，支持按上下文设置较大的输出上限，处理截断回复，聊天期间暂停主动搭话和漫游。控制台新增多形象版下载入口。

本版使用 Electron 37。

## 已实现

- 24 个动作，每个动作 24 帧，使用本地 WebP 精灵图离线播放。
- 动作素材来自用户导出的**透明 PNG 序列**，`tools/alpha_video_to_sprites.py` 只做取帧、对齐与拼图，不抠像、不改动像素。
- 动作列表使用各动作最具代表性的关键帧，而不是统一显示动作第一帧。
- 透明置顶窗口、托盘、拖拽、缩放、位置持久化。
- 单击摸头、双击小跳、右键面板；循环动作手动触发后会自动回待机。
- 多轮 AI 对话，兼容 OpenAI Responses 与 Chat Completions；模型回复会校验文字和动作白名单。
- 控制台的「对话」与独立窗口共享本次运行中的聊天记录、附件展示和清空操作。
- 实验性模型能力设置：可配置上下文预算、最大输出 tokens、图像输入、推理能力和 `none / minimal / low / medium / high / xhigh / max` 档位；Token 数量支持 `32K`、`1M` 等常用单位。主动回应与连接测试固定关闭推理。
- 聊天可上传图片；也可输入用户明确提供的本机文件路径，读取常见文本、代码、CSV/JSON 和图片后参与本轮对话。
- 普通聊天可记录明确的长期用户偏好，本地最多 12 条、90 天自动清理，并支持查看、删除、整理和清空。
- 聊天、设置、日程、缩放和控制台窗口的整个标题文字区均可拖动，浮动窗口不再显示系统黑边或深色外投影。
- 女性用户称呼 `ee`、男性用户称呼 `99`，支持桌宠昵称和用户自定义称呼。
- 本机日程提醒，支持每天重复与错过后的顺延。
- GitHub Release 更新检查，按平台/架构选包，支持国内镜像和强制 SHA256 校验。
- 图片和文件不会自动扫描；只有用户手动上传或点击读取后，内容才会随消息发往所配置的 API。
- AI 主动气泡可根据本机空闲时长个性化回应；只有开启“允许 AI 使用粗粒度电脑使用情境”后，才会额外发送前台软件类别。不会采集窗口标题、文件名、截图或键盘输入。

## 隐私与 AI 风险

安装程序会在安装前显示 **隐私声明与 AI 风险告知**，用户必须确认后才能继续：

- 默认不读取屏幕、窗口标题、文件名、键盘输入或剪贴板；
- 只有用户主动输入/上传的内容才会发往用户自己填写的 AI 服务商；
- AI 回复由第三方大模型生成，**真实性无法保证、可能产生幻觉**，不可作为医疗/法律/财务依据；
- 启用 AI 后由服务商按量计费，**长上下文、图片、频繁对话都会产生额外费用**，本程序不代扣也不承担。

完整文本见 `docs/隐私与AI风险.md`，应用内「关于」页也可查阅。

## 运行数据

安装包为当前用户安装，也可直接使用便携 ZIP。

- Windows：`%APPDATA%\com.guitong.tiaotiao.electron\`
- macOS：`~/Library/Application Support/跳跳公主桌宠`
- Linux：`~/.config/跳跳公主桌宠/`

设置、API Key、长期记忆和日程都保存在该目录；覆盖升级不会清空。API Key 用系统加密存储（Windows DPAPI），不会写入源码、安装包或日志。

## 本地构建

```powershell
cd pets\tiaotiao
npm ci
npm test
npm run test:ui
npm run test:chat     # 本地模拟 API，通过真实 Electron 验证跨窗口聊天和桌宠动作
npm run dist:win      # Windows: nsis + zip
```

```bash
npm run dist:mac      # macOS: dmg + zip
npm run dist:linux    # Linux: AppImage + deb
```

## 多平台 CI

`.github/workflows/build.yml` 在 `v*` 标签或手动触发时，用矩阵按 **平台 × CPU 架构** 各出一套安装包：

| 任务 | 运行器 | 产物 |
| --- | --- | --- |
| windows-x64 | `windows-latest` | NSIS 安装包 + 便携 ZIP |
| windows-arm64 | `windows-11-arm` | NSIS 安装包 + 便携 ZIP |
| macos-arm64 | `macos-latest`（Apple Silicon） | dmg + zip |
| macos-x64 | `macos-latest`（交叉构建 Intel） | dmg + zip |
| linux-x64 | `ubuntu-latest` | AppImage + deb |
| linux-arm64 | `ubuntu-24.04-arm` | AppImage + deb |

发布 job 会汇总全部产物、生成 `SHA256SUMS.txt` 再上传到 Release。所有产物都**未签名**，ad-hoc 签名也已放弃（见下面的安装提示）。

## 联网搜索

设置里的「联网搜索」开启后，程序会把服务商的 `web_search` 工具挂到请求上，由模型自己决定何时搜索、搜什么：

- 只在普通聊天与群聊里启用，主动气泡、连接测试不带搜索。
- **本机不代查**：不接第三方搜索 API，也不保存搜索服务商的 Key。
- 模型或网关不接受该工具（HTTP 400/422）时，自动放弃联网、按普通对话作答，并在 `startup.log` 记录 `AI web search unsupported`。
- 目前只支持 Responses 接口；Chat Completions 需在服务商侧自行开启联网。
- 「检测模型是否支持」会带工具发一次最小请求，只判断是否被拒绝，不产生对话内容。

大湾鸡的内容主要发布在小红书、微博等中文平台，境外搜索命中率低，搜不到时角色会如实说不确定。

## 桌宠间通信（预留接口）

`runtime/electron/pet-link.js` 提供同机多只桌宠互相说话的本地总线，默认关闭（设置项 `pet_link_enabled`）。

- 只绑 `127.0.0.1:48710`，不对外监听、不经过任何外部服务器。
- 第一个启动的实例当 broker，其余实例连接后由它转发；broker 退出后客户端自动重新竞选。
- 消息信封：`{ v, id, from, to, kind, name?, text?, action?, ts, replyTo? }`，`kind` 限 `hello / presence / say / action / invite / reply / bye`，`to` 为实例 ID 或 `*`（广播）。
- 主进程 IPC：`petlink_status`、`petlink_peers`、`petlink_send`、`petlink_group_say`；事件 `petlink-message`、`petlink-peers`。
- 群聊（用户 + N 只桌宠）走 `purpose: 'group'`：`persona.js` 会注入在场名单，并禁止替别人发言。

目前只打通了传输层与会话协议，还没有接 UI 与自动应答；启用后可在日志里看到 `petlink message` / `petlink group say`。

## macOS 安装提示

macOS 包**没有 Apple 开发者证书，也没有 ad-hoc 签名**（v1.0.1 起彻底不做），也没有 notarize。首次打开可能遇到两种情况：

1. **「无法验证开发者」** —— 右键点击 App →「打开」→ 再点「打开」。
2. **「已损坏，无法打开」** —— 这是下载时附带的隔离属性导致的，执行：

```bash
xattr -dr com.apple.quarantine /Applications/TiaoTiaoPet.app
```

在 Finder 里应用显示为「跳跳公主桌宠」，但磁盘上的包名是 `TiaoTiaoPet.app`。

要彻底消除提示需要 Apple Developer ID（99 USD/年）并做 notarize，目前没有，也不打算用 ad-hoc 签名绕过。

## 校验

```powershell
python pets\tiaotiao\scripts\verify-assets.py
node pets\tiaotiao\scripts\verify-ui.mjs
npm test
```

## 授权

代码使用 MIT；角色美术素材使用仓库根目录的 CC BY-NC-SA 4.0 约定。角色形象权利归原权利方，本项目不代表广州文化策划传播有限公司或相关官方机构。
