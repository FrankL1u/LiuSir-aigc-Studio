# LiuSir AIGC Studio · 刘Sir AI 影视工作室

LiuSir AIGC Studio 是刘Sir 为影视创作者搭建的 AI 工作室，把编剧、导演、分镜、美术和后期的工作方法整理成一套可协作的 Skills。你可以带着一句故事想法来，也可以带着一版剧本、一组参考图或已经拍好的素材来。告诉导演工作台这次想做到哪一步，它会调用相应的 Skill，把成果写进你的作品目录。

工作室适用于微电影、短剧、漫剧、广告、MV 和 vlog。剧本、导演方案、分镜和生成提示词都有各自的文件。做到一半可以停下来改稿，下次从同一目录继续，也可以只委托一个镜头。[工作室入口](SKILL.md) · [项目文件规则](references/项目文件规则.md)

从单镜、整页故事板或视频提示词改稿时，工作室按[创作变更与双向同步](references/创作变更与双向同步.md)核对前后镜和上游决定，更新受影响的工作稿，列出待更新素材。试拍方案单独保留。

## 按当前进度开始

| 已有材料 | 可以这样委托 | 交付内容 |
| --- | --- | --- |
| 想法或简报 | 从主角的行动切入，先给我几个开场方向。 | 开场构思及各自的叙事侧重点 |
| 已定剧本 | 把这一场拆成分镜，写清人物走位和切点。 | 按原场次编排的五列文字分镜 |
| 文字分镜 | 按原镜序画出整场故事板，检查道具是否接得上。 | 分页故事板、原镜对应关系和连续性检查结果 |
| 故事板 | 把选中的一格改成背拍，同步相关文案。 | 修订后的画格、受影响的分镜和需要复核的下游内容 |
| 已采用的镜头 | 按动作连续性分组，写出指定模型的提示词。 | 分组依据、提示词和对应参考素材 |
| 可用素材 | 试剪这段，保留动作声，标出配乐进出点。 | 剪辑单与约定范围的试剪片段 |

需要用 LibTV 制作时，可以先把分镜和参考图同步到画布，检查后再指定生成哪一组、几条。实际生成需要可用的 LibTV 账号和 CLI。[LibTV 画布制作说明](skills/liusir-libtv-production/SKILL.md)

## 快速开始

下载整个仓库，准备一个存放作品的文件夹。在能读取本地文件、写入作品目录并运行 Python 3 的 AI 助手中，把仓库根目录的 `SKILL.md` 指给助手，再告诉它作品要存在哪里。

把下面的目录、创作意图和当前任务换成自己的实际内容。

> 请读取「〈工作室目录〉/SKILL.md」，按刘Sir AI 影视工作室的流程协助我。作品放在「〈作品目录〉」。我想拍〈主题与创作意图〉，这次先做〈当前任务〉。

已有剧本时，可以把文件放进作品目录，直接说“读一下这版剧本，帮我把最后一场拆成分镜”。下次打开同一作品目录，告诉工作室“继续上次的分镜”，它会读取已保存的稿件和进度。

<details>
<summary>Codex 接入示例（macOS / Linux）</summary>

如果当前 Codex 环境已配置 Skills 目录，可将工作室链接到该目录。从仓库根目录执行以下命令，在提示时输入该目录的实际路径。

```sh
printf 'Codex Skills 目录：'
IFS= read -r skills_dir
[ -d "$skills_dir" ] && ln -s "$PWD" "$skills_dir/liusir-aigc-studio"
```

在 Codex 中打开作品目录，新建对话，输入 `$liusir-aigc-studio` 并描述这次想做的事。

</details>

## 在哪里看项目

在对话里说 **“打开项目工作台”**，或直接调用 [`$liusir-workbench`](skills/liusir-workbench/SKILL.md)，就能在本机浏览器里看作品总览、制作阶段和已有文件。同一目录管理多部作品时，从总览顶部切换片名。也可以直接打开本地文件，例如单片项目中的 `影片/剧本.md`、`影片/分镜.md` 和 `影片/视频提示词.md`。多集项目的对应文件保存在 `影片/EP001/` 等分集目录。

[资产与逐镜制作](references/资产与逐镜制作.md)说明如何复用图形、声音、动画等资产，如何把一镜的实拍、生成和合成分别记入制作计划，以及如何关联故事板与单镜图。

<details>
<summary>从终端打开或关闭工作台</summary>

从仓库根目录运行，将路径替换为你的作品目录或多个作品的父目录。首次打开会在指定工作区生成 `.liusir-dashboard/app/`，后续打开会复用它。保留这个目录，之后在作品根目录运行 `python3 -B .liusir-dashboard/app` 即可独立打开工作台。

```sh
python3 -B skills/liusir-workbench/scripts/dashboard_server.py --workspace "<作品目录>" --detach --open
```

关闭工作台时，在同一目录运行以下命令。

```sh
python3 -B skills/liusir-workbench/scripts/dashboard_server.py --workspace "<作品目录>" --stop
```

</details>

## 工作室有哪些工种

<details>
<summary>查看各工种的用途、典型交付物和 Skill 入口</summary>

### 创作、制作与审查

| Skill | 说明 | 用途 | 典型交付物 |
|---|---|---|---|
| **导演访谈** · [liusir-director-grill](skills/liusir-director-grill/SKILL.md) | 项目基本信息采集与深度访谈 | 采集已有想法、材料和创作边界 | 项目卡及按需保存的导演访谈记录 |
| **项目网页工作台** · [liusir-workbench](skills/liusir-workbench/SKILL.md) | 在本机浏览器查看已有作品 | 打开、查询或关闭工作台，切换作品 | 作品总览、制作进度、分镜与资产预览 |
| **编剧与导演** · [liusir-ai-director](skills/liusir-ai-director/SKILL.md) | 从故事、剧本到分镜前的导演决策 | 定全片方向，写或改剧本，设计观众何时知道什么 | 项目卡（全局创作 brief）、剧本或修订稿、剧本诊断、导演阐述、逐场导演处理；完整工作台可含制片约束、资产与场次表 |
| **短剧生产统筹** · [liusir-production-planning](skills/liusir-production-planning/SKILL.md) | 把导演决定拆成可执行、可检查的制作要求 | 开拍前理清角色与道具状态、空间走位、光源和动作衔接 | 资产与状态要求、调度图、布光图、动作分解或草图转镜头说明、生成前检查结果，向提示词工种交接镜头与资产条件 |
| **分镜与摄影** · [liusir-storyboard](skills/liusir-storyboard/SKILL.md) | 把剧本和已定导演方案落实到镜头 | 比较拍法，设计观看顺序、切点、运镜、表演与声音 | 备选拍法、五列分镜表（时间、景别／机位、摄影机、画面与动作、台词／声音）或局部修订稿；要求出图时可交分镜图 |
| **视频与配乐提示词** · [liusir-video-prompts](skills/liusir-video-prompts/SKILL.md) | 承接分镜、导演声音和资产设定 | 规划单拍与多镜合生，按目标模型适配，为指定音乐区间写配乐词 | 《视频提示词.md》中的分组与提示词、六模块母稿、模型投送稿、配乐提示词 |
| **视频生产与后期** · [liusir-video-production](skills/liusir-video-production/SKILL.md) | 执行视频生成、选片、剪辑、声音与回看修复 | 制作单镜小样、修订已有片段，或把镜头组装成完整影片 | 按委托交付剪辑单、试剪片段或整片；视频附时长、格式和验收状态 |
| **作品审查** · [liusir-film-review](skills/liusir-film-review/SKILL.md) | 独立审稿、导演评镜与返修复审 | 对照创作意图、画面与声音，检查单项或跨阶段成果 | 有范围和版本的结论、关键证据、局部修法与负责工种 |
| **LibTV 画布制作** · [liusir-libtv-production](skills/liusir-libtv-production/SKILL.md) | 独立管理 CLI、作品与画布关联 | 预览和同步指定场组、按画布手改生成、高清与下载 | 画布链接、候选记录、按来源命名的实际素材 |

### 人物、场景与道具资产（3 项）

| Skill | 说明 | 用途 | 典型交付物 |
|---|---|---|---|
| **人物资产** · [liusir-character-design](skills/liusir-character-design/SKILL.md) | 固定人物身份、外形、服装与剧情状态 | 建立下游镜头可复用的角色参考 | 人物设定、参考图任务说明与提示词、锁定特征与验收要求；完整视图规格为正面全身、90°侧面全身、背面全身和头至腰中景 |
| **场景资产** · [liusir-set-design](skills/liusir-set-design/SKILL.md) | 设计场景美术、空间关系、构图与光色 | 同一地点换机位或拍反打时保持空间一致 | 空间设定、参考图任务说明与提示词、机位与连续性要求；常规采用主图加反打图，可扩展多机位或九宫格 |
| **道具资产** · [liusir-prop-design](skills/liusir-prop-design/SKILL.md) | 确定道具的形制、材质、使用方式与状态变化 | 保证关键道具在全景、特写和不同场次中能够对应 | 道具设定、参考图任务说明与提示词、多视角或关键细节方案；按需附剖面、状态对照和验收要求 |

### 题材与影像美术（2 项）

| Skill | 说明 | 用途 | 典型交付物 |
|---|---|---|---|
| **题材视觉设计** · [liusir-visual-style](skills/liusir-visual-style/) | 收录 10 个题材的视觉设计方法与参考资料 | 分镜、人物、场景和道具设计可按题材选读。[赛博朋克](skills/liusir-visual-style/cyberpunk-design/SKILL.md)、[史诗](skills/liusir-visual-style/epic-design/SKILL.md)、[奇幻](skills/liusir-visual-style/fantasy-design/SKILL.md)、[恐怖](skills/liusir-visual-style/horror-design/SKILL.md)、[黑色电影](skills/liusir-visual-style/noir-design/SKILL.md)、[爱情](skills/liusir-visual-style/romance-design/SKILL.md)、[武侠](skills/liusir-visual-style/wuxia-design/SKILL.md)、[战争](skills/liusir-visual-style/war-design/SKILL.md)、[国风](skills/liusir-visual-style/guofeng-visual-director/SKILL.md)、[硬科幻](skills/liusir-visual-style/hard-sci-fi-visual-director/SKILL.md) | 视觉方案、镜头或资产设计要点、提示词、画面诊断 |
| **成年女性影像美学** · [liusir-female-portrait](skills/liusir-female-portrait/SKILL.md) | 统筹人物神态、动作、造型、场景与摄影质感 | 制作主题人像、强风格肖像或幻想人物的真人化形象 | 按需交影像方案或实际图片、完整提示词、参考使用说明；可附 X 平台图文草稿 |

### 市场研究与知识管理（2 项）

| Skill | 说明 | 用途 | 典型交付物 |
|---|---|---|---|
| **影视市场研究** · [liusir-market-research](skills/liusir-film-analysis/liusir-market-research/SKILL.md) | 用官方和权威来源研究市场、平台与题材 | 评估题材机会、比较平台表现或解释指标口径 | 单项问题的结论与来源；完整研究交正式报告及待批准的知识候选记录 |
| **研究知识入库** · [liusir-knowledge-base](skills/liusir-film-analysis/liusir-knowledge-base/SKILL.md) | 审核已获批准的研究结论并管理版本 | 长期维护可复查的市场判断，处理过期数据和冲突口径 | 知识条目、来源与证据等级、有效期与复查日期、版本历史、写入回执 |

</details>

## 来源与许可

- [工作台 MIT 许可](skills/liusir-workbench/LICENSE)
- [ZenStory 视频提示词参考与许可](skills/liusir-video-prompts/upstream-guide.md)
- [ai-film-skills 项目](https://github.com/62656456/ai-film-skills/tree/5fda5740853969c3dcb690b5b386dd1acc4c5f02) · [Apache 2.0 许可](skills/liusir-storyboard/LICENSE) · [商业使用说明](https://github.com/62656456/ai-film-skills/blob/5fda5740853969c3dcb690b5b386dd1acc4c5f02/COMMERCIAL_USE.md)
- [上游第三方声明](THIRD_PARTY_NOTICES.md)
