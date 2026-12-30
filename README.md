# Motrix 多功能下载扩展

一个面向 Chromium 浏览器的 Motrix 浏览器扩展，提供下载接管、网页媒体探测和 YouTube 画质列表入口。下载任务通过 Motrix 浏览器桥交给 Motrix；扩展本身不保存下载文件，也不内置 yt-dlp 下载器。

## 当前能力

- **普通下载接管**：可将浏览器发起的常规 HTTP/HTTPS 下载交给已配对的 Motrix。
- **网页媒体探测**：从当前标签页收集可见的媒体请求，并尝试识别普通媒体、HLS 和 DASH 资源；可将识别到的链接交给 Motrix。
- **YouTube 画质列表**：连接 Motrix 后，请求 Motrix 的 `media/formats` 能力获取当前视频可用格式。选择某个格式后，扩展把当前 YouTube 页面地址和 Motrix 返回的格式标识交给 Motrix，由 Motrix 本机解析器创建任务。这样不会把已经过期的 `googlevideo` 临时签名链接当作长期下载地址。
- **连接和配对**：通过 Motrix 浏览器桥完成首次配对，之后尝试自动重连。
- **手动添加链接**：可以在扩展弹窗中提交 HTTP、HTTPS 或 magnet 链接。

### YouTube 音视频说明

YouTube 常把高画质视频轨和音频轨分开提供。画质列表由 Motrix 返回，扩展按 Motrix 给出的格式标识提交任务；是否能将分离的音视频轨合并成一个带声音的视频文件，取决于 Motrix 当前版本的解析与合并能力、该视频的格式组合和本机运行环境。扩展不自行下载第二条轨道，也不做转码或封装。若任务完成后只有声音或只有画面，请先在列表中选择明确标注为视频/音画合一的项目；如果 Motrix 没有提供可合并格式，这个扩展无法保证生成完整的 MP4。

## 安装

### 直接加载仓库中的扩展

1. 下载或克隆本仓库。仓库根目录就是扩展目录。
2. 在 Chrome 打开 `chrome://extensions`，或在 Edge 打开 `edge://extensions`。
3. 开启“开发者模式”。
4. 点击“加载已解压的扩展程序”（Edge 中为“加载解压缩的扩展”），选择仓库根目录。
5. 保持 Motrix 正在运行，并在扩展弹窗中点击“连接 / 配对 Motrix”。按 Motrix 提示完成首次配对。

仓库已包含扩展运行所需的 `src/generated/mdxp-runtime.bundle.js`，普通安装不需要执行构建。

### 从源码重新构建

在仓库根目录执行：

```powershell
pnpm install --frozen-lockfile
pnpm run build:bridge
```

重新构建后，在浏览器扩展管理页点击扩展卡片上的“重新加载”。

## 配对 Motrix

1. 安装并启动支持浏览器桥及 MDXP `media/formats` 能力的 Motrix 版本。
2. 打开扩展弹窗，点击“连接 / 配对 Motrix”。
3. 若 Motrix 显示一次性配对码，在有效期内输入完整配对码并在 Motrix 中确认。
4. 状态显示“已配对”后再使用下载接管和 YouTube 画质列表。

如果本地 Motrix 浏览器桥要求显式信任扩展 ID，可在 Motrix 的集成/浏览器桥设置中添加该 ID。仓库提供可选 PowerShell 脚本 `tools/manage-motrix-bridge-origin.ps1`，用于将指定 Chrome 扩展 ID 加入 Motrix Native Messaging allowlist；脚本会先备份现有清单并保留其他条目：

```powershell
.\tools\manage-motrix-bridge-origin.ps1 -ExtensionId <32位Chrome扩展ID>
```

编辑 allowlist 后重启 Motrix 和浏览器。扩展 ID 可在 `chrome://extensions` 的扩展详情中查看。仅在 Motrix 桥接设置要求时使用此脚本。

## 使用

### 普通下载接管

先完成配对并开启扩展的下载接管选项。之后点击网页上的普通下载链接；任务应出现在 Motrix 中。接管不保证覆盖所有网站自定义下载器。

### 探测网页媒体

1. 打开目标网页并开始播放媒体，让播放器发起媒体请求。
2. 点击扩展图标并扫描当前页；必要时刷新网页后再次扫描。
3. 选中探测到的媒体或播放列表并发送到 Motrix。

DRM 加密内容、`blob:` 播放器地址、仅在特定会话内可用的资源和未被浏览器请求的媒体，可能无法探测或下载。复杂 HLS/DASH 清单也受 Motrix 对相应清单和分片方式的支持限制。

### YouTube 选择画质并交给 Motrix

1. 打开 YouTube 视频页面，确认 Motrix 已配对且视频可以正常播放。
2. 打开扩展弹窗，在 YouTube 区域选择重新读取/扫描格式。
3. 从 Motrix 返回的格式列表中选择需要的画质或音频格式。
4. 扩展将页面地址和所选格式提交给 Motrix；后续解析和传输由 Motrix 完成。

如果列表为空或显示格式不可用，先在 YouTube 页面播放一小段视频，再刷新或重新扫描。选择后不要在提交期间切换到另一个视频页面。

## 常见异常

| 现象 | 常见原因与处理 |
| --- | --- |
| 扩展显示 Motrix 未连接 | 确认 Motrix 已启动且浏览器桥已启用；重启 Motrix 和浏览器后重新配对。检查 Motrix 是否信任当前扩展 ID。 |
| 配对码无效、超时或提示限流 | 配对码是短时且一次性的。重新发起配对，使用 Motrix 当前显示的完整代码；连续失败时等待限流退避结束再试。 |
| YouTube 格式列表为空/无法解析 | 确认视频能在当前浏览器播放，保持在同一视频页面并重新扫描；更新到支持 MDXP `media/formats` 的 Motrix 版本。部分受限、年龄验证、地区限制或不可用视频无法解析。 |
| HTTP 403、签名过期 | YouTube 媒体 URL 带有短时签名，页面播放或网络路径变化后会失效。回到视频页重新播放并扫描、重新提交页面解析。网络/VPN 出口可能影响 YouTube 可达性；更换线路有时能恢复，但不能保证所有格式可用。 |
| Motrix 任务一直为 0 B、超时或 TLS/SSL 错误 | 检查目标域名是否能从本机网络直接访问、VPN 路由是否稳定、系统时间是否正确，然后刷新媒体链接并重试。某些代理只作用于浏览器而 Motrix 未走同一路由，导致浏览器可播但 Motrix 无法下载。 |
| 下载结果只有音频或只有视频 | 可能选中了音频专用或无音频的视频轨。检查格式标签并选择音画合一项；若只有分轨格式，最终合并由 Motrix 负责，本扩展不做合并，结果取决于 Motrix 的解析/合并支持。 |
| 文件已下载但本机播放器无画面/无声 | YouTube 可能提供 AV1/VP9 等编码。用支持该编码的播放器（例如 VLC）检查；扩展不会强制转成 H.264。 |
| 扩展更新后加载失败 | 在扩展管理页查看错误详情；从仓库重新下载完整目录，确认 `src/generated/mdxp-runtime.bundle.js` 存在，再点击“重新加载”。 |

## 已知边界

- 需要 Motrix 正在运行并可通过浏览器桥连接；扩展不是独立下载器。
- YouTube 可用格式和下载成功率由 Motrix 解析器、视频权限、地区和网络决定。
- 403、VPN/代理、DNS、TLS 和服务端限速问题无法由扩展保证消除。
- 不支持绕过 DRM、登录限制或平台访问控制。
- 当前没有承诺音视频分轨必定合并，也不提供编码转换。

## 项目文件

- `manifest.json`：Chromium Manifest V3 扩展清单。
- `src/`：下载接管、媒体探测、弹窗界面及 Motrix 桥接代码。
- `src/generated/mdxp-runtime.bundle.js`：随扩展加载的 MDXP 运行时构建文件。
- `tools/manage-motrix-bridge-origin.ps1`：可选的 Motrix Chrome Native Messaging allowlist 管理脚本。
