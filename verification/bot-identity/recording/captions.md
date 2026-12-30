# Recording captions & timestamps

- File: `recording/bot-identity-electron.webm` (VP9, 1280×720, 10 fps)
- Duration: 01:11 (71.5s)
- Captions are burned in by the verification harness overlay (real Electron page DOM).

| Start | Scene | Title | Key conclusion |
| --- | --- | --- | --- |
| 00:00 | 场景 1 | 升级迁移：旧 Bot 没有 sprite 字段，仍按确定性规则呈现 Prompt Sprite | Yancy→chevron · Scout→query · Nova→glob · Forge→hash · Verity→cursor · Kestrel→brace · Cinder→percent · Patch→plus；重启不变 |
| 00:04 | 场景 2 | 编辑 Bot：单一平面 Sprite Picker（112px 全尺寸预览 + 12 精灵网格 + 6 强调色） | 合并后保留 v0.102.0 Settings 字段（Harness/Permission/Provider）；方向键可选精灵；At sign + Rosewood 保存后同步侧栏 28px / 回复头 18px / 群组 17px |
| 00:08 | 场景 2 · 保存 | 保存后同步：侧栏 28px、群组 17px 成员面、群组头部 22px、回复头 18px 全部更新 | PATCH /bots 更新身份；API 同步群成员与历史回合；无需重开对话 |
| 00:12 | 场景 3 | 新建 Bot：输入名称后自动建议默认精灵，可手动覆盖为 Percent / Slate；创建后直接进入列表 | 同一 BotAvatarPicker 复用于 New Bot；提交写入 sprite/accent（并兼容旧 shape/color 镜像） |
| 00:17 | 场景 3b | 群组标识：{ } 花括号框住最多 3 个紧凑精灵 + 等宽 +N；支持 0 / 1 / 2 / 3 / 5+ 成员 | 基于 v0.103.0 单一 Group = 单一 Chat 结构；新建群组与 Manage members 增删成员后，侧栏行与头部（22px）实时同步 |
| 00:32 | 场景 4 | 状态与身份解耦：Working / Needs you / Idle / Stopped 只由状态点 + 文案表达 | Stopped 头像保持 100% 不透明、不加灰；不再有 is-stopped / 眼睛变形 / 状态类；眼睛仅保留细微眨眼 |
| 00:42 | 场景 5 | 层级：Prompt Sprite（Bot）不抢过 Claude / Codex / Antigravity 的 harness 标记 | 哑光墨线 + 单一强调色 + 双胶囊眼、无光晕；在 light 与 dark 下均安静于全彩 harness 标记（同屏 24px/28px） |
| 01:04 | 场景 6 | Harness Switch（v0.102.0）与 Group Chat 合并：切换 Agent + 修改精灵 → 确认弹窗 → 新 Home Chat | 保留 Provider 校验 / 确认弹窗 / Start fresh；确认后身份写入、44px 设置头、28px 侧栏行、群成员面同步更新 |

