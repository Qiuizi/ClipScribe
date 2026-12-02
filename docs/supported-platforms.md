# 支持的平台

> 本页由 `src/shared/platforms.json` 生成，请改 JSON 后运行 `node scripts/gen-platforms-doc.cjs`，不要手改。

数据更新于 2026-12-02；随包 yt-dlp 版本 2026.11.23。

状态说明：

- **已实测**：在打包版里用公开视频走完 导入 → 选段 → 转写 → 导出 SRT 和 MP4。
- **实验性**：能解析到视频，但还没有在打包版里走完全流程，或只用很少几条链接验证过，可能随网站改版失效。
- **需要登录**：匿名访问被网站拒绝，需要在「粘贴链接」里选择从浏览器读取 cookies，或导入 cookies.txt。
- **暂不支持**：实测不能下载，界面会给出中文原因。

## 国内平台

| 平台 | 状态 | 下载方式 | 识别的域名 | 说明 |
| --- | --- | --- | --- | --- |
| 抖音 | 已实测 | 内置浏览器解析 + 分块下载 | douyin.com、iesdouyin.com | 走内置浏览器解析 + 分块下载，解析较慢（通常 1–3 分钟）。 |
| 哔哩哔哩 | 已实测 | yt-dlp | bilibili.com、b23.tv、bili2233.cn | 大会员、付费内容需要登录。 |
| 快手 | 实验性 | 读分享页视频地址 + 分块下载 | kuaishou.com、kuaishou.cn、chenzhongtech.com、gifshow.com | 读取分享页里的视频地址，不需要登录，最高 1080p。 |
| 小红书 | 实验性 | yt-dlp | xiaohongshu.com、xhslink.com | 需要带 xsec_token 的完整链接或 App 分享文案；图文笔记没有视频。 |
| 西瓜视频 | 需要登录 | yt-dlp | ixigua.com | 需要从浏览器读取 cookies 或导入 cookies.txt。 |
| 微博 | 实验性 | yt-dlp | weibo.com、weibo.cn、t.cn | 公开视频可直接下载。 |
| 知乎 | 实验性 | yt-dlp | zhihu.com | 知乎视频（zvideo）。 |
| 腾讯视频 | 实验性 | yt-dlp | v.qq.com、m.v.qq.com、video.qq.com、wetv.vip | 只支持公开的预告、花絮等短片；会员正片有加密，不支持。 |
| 爱奇艺 | 暂不支持 | yt-dlp | iqiyi.com、iq.com | yt-dlp 目前读不出爱奇艺的视频流；会员内容有加密，不支持。 |
| 优酷 | 暂不支持 | yt-dlp | youku.com | 优酷对非官方客户端返回风控错误；会员内容有加密，不支持。 |

## 境外平台

| 平台 | 状态 | 下载方式 | 识别的域名 | 说明 |
| --- | --- | --- | --- | --- |
| YouTube | 已实测 | yt-dlp | youtube.com、youtu.be、youtube-nocookie.com | 部分视频要求登录验证，可导入 cookies。部分地区需要代理。 |
| TikTok | 实验性 | yt-dlp | tiktok.com | 公开视频；部分地区需要代理。 |
| X / Twitter | 实验性 | yt-dlp | x.com、twitter.com、t.co | 公开帖子里的视频；敏感内容需要登录。 |
| Instagram | 实验性 | yt-dlp | instagram.com、instagr.am | 公开 Reels / 视频可用，很多内容要求登录，需导入 cookies。 |
| Facebook | 实验性 | yt-dlp | facebook.com、fb.watch、fb.com | 公开页面的视频可用；个人动态和私密内容需要登录。 |
| Vimeo | 需要登录 | yt-dlp | vimeo.com | Vimeo 网页端现在要求登录，请导入 cookies。 |
| Twitch | 实验性 | yt-dlp | twitch.tv | 支持剪辑（clips）和往期直播回放（VOD）。 |
| Reddit | 需要登录 | yt-dlp | reddit.com、redd.it | Reddit 要求登录才能读取视频，请导入 cookies。 |
| Dailymotion | 实验性 | yt-dlp | dailymotion.com、dai.ly | 公开视频可直接下载。 |

## 其他网站

yt-dlp 支持的其他网站（上千个）也可以直接粘贴链接试试，界面会显示域名；没有逐一核对。

## 不会做的事

- 不绕过付费墙、会员权益，不下载有 DRM 加密的内容（爱奇艺、优酷、腾讯视频的会员正片等）。
- 不收集你的账号密码；需要登录时只读你自己提供的 cookies，并且只在本机使用。
