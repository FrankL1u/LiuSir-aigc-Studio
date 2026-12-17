---
name: liusir-video-production
description: 根据已有素材或已定分镜执行视频生产与后期。支持按需制作分镜预演图、带台词及临时配音的动态分镜，也支持明确委托的视频生成、片段回看、选条、编写或修订剪辑单、局部试剪、字幕混音和整片渲染验收。仅要求剪辑单时交付经过核对的 Markdown。
---

# 视频生产与后期

工作室项目中调整已有镜头、生成方案或剪辑，或将试剪结果采纳为新设计时，先按[创作变更与双向同步](../../references/创作变更与双向同步.md)核对并同步受影响的决定，直接调用本技能时同样执行。

工作室项目（含 film-drama.json）按[资产与逐镜制作](../../references/资产与逐镜制作.md)选择保存位置、回读并登记。先核对本片《制作计划.json》（如有），沿用原镜号、工序和所选资产。视频分组与投送只覆盖受托生成的部分，保留其余镜头的实际制作方式。

## Outcome

For a cut-list request, deliver the checked cut list. For a video request, deliver the actual video artifact requested. A finished-film request needs an assembled film; an explicitly requested single-shot video or video test stays within that scope. Storyboards, prompts and QC reports are supporting artifacts, not proof of video delivery.

## 按需分镜预演

创作者在对话中要求看剪辑效果时，按[分镜预演](references/分镜预演.md)用已有剪辑组件制作指定镜头或场次的联排图或动态分镜。字幕与临时配音按本次委托加入。此项由 Skill 执行，工作台仅供回看；流程阶段完成时也不自动制作。

## 已有素材与剪辑交付

已有素材可直接从选条开始。回看源片、标定可用区间，将采用的镜序、入出点、声音与字幕写入本片唯一的 `剪辑单.md`。按[剪辑流程与工具](references/editing-workflow.md)执行本次委托：

| 委托 | 交付 |
| --- | --- |
| 编写或修订剪辑单 | 保存剪辑单，运行 `check`，交付 Markdown 与检查结果。 |
| 试剪指定场次或镜头 | 按指定范围检查、渲染、测量（`--partial`），回看并交付 `制作成果/试剪/` 中的样片。 |
| 剪成整片 | 按剪辑单渲染到 `制作成果/成片/`，测量并完整回看，交付可播放文件与验收状态。 |

回看片段、选条和验收试剪／成片时，检查实际画面中的中文，包括场景内的文字、字幕和后期字卡。有中文的剪辑段按[画面中文核对](references/editing-workflow.md#画面中文核对)记录原文、时间点和目视结果。

## Entry and handoff

Read the latest request in its current stage. “Test”, “show the result”, or a film example does not by itself authorize media generation. Creative shot ideas stay as optional text describing the intended image, story purpose, camera or edit, and tradeoffs. They do not require an account, credits, reference upload or a playable sample. Adopting an idea authorizes only the adoption named by the user, not a subsequent generation step.

For new footage, start production only when the requested video task is authorized. Use its current director plan, storyboard, approved assets and entry/exit states as the handoff. Complete only missing decisions needed for execution; do not rerun every upstream Skill or redesign locked shots. New creative alternatives remain separate suggestions until specifically adopted; do not add them to the production queue.

For new studio footage, use the selected group, model submission text, reference order and audio route delivered by [视频与配乐提示词](../liusir-video-prompts/SKILL.md). Route missing or revised prompt units there. For standalone production without a studio handoff, use the local compiler below.

When LibTV is the selected platform, hand the chosen unit, submission text, references and requested operation to [LibTV 画布制作](../liusir-libtv-production/SKILL.md). Use the returned take and local media for review or editing.
For LibTV, the no-automatic-generation rule applies in both execution modes, including repairs. A general film request, a ready handoff, or an instruction to continue does not authorize submitting a generation job. Carry through the user's explicit generation action and scope. If absent, return the prepared canvas and stop.

## Choose the execution mode

### Autonomous production mode

Use this mode when the user asks for an actual video or film and delegates the necessary directing and production decisions. A test of Skill instructions or creative thinking alone is not this mode.

- Read the project knowledge, current script, approved assets, visual rules, decisions, and checkpoints.
- Make the director decisions independently.
- Design the shot groups, prompts, production route, generation, selection, edit, sound, review, and repairs.
- Do not push ordinary directing decisions back to the user.
- Ask only when a missing choice materially changes story meaning, spend, permissions, publication, or an already locked structure.

### User-directed execution mode

Use this mode when the user supplies or has repeatedly adjusted a storyboard, timing, shot order, staging, dialogue, or prompt structure.

- Treat the user-locked structure as authoritative.
- Change only the requested scope.
- Do not add shots, remove shots, reorder beats, rewrite dialogue, or replace staging in the name of optimization.
- If a requested result conflicts with the locked structure, identify the exact conflict and its visible consequence before proposing a change.

## Run the autonomous workflow

1. **Lock sources and acceptance.** Identify the unique project, current script version, approved assets, fixed decisions, requested video scope, permissions, cost boundary, and relevant acceptance checks. Reuse verified, unchanged context; a local correction reads the affected material and required continuity, not the whole project again. Separate verified facts, unknowns, assumptions, and conventions.
2. **Interpret the script.** Determine the dramatic event, character objective, power relation, information reveal, physical action, emotional turn, sound cue, entry state, and exit state. Read [autonomous-production-workflow.md](references/autonomous-production-workflow.md) for the auditable decision framework.
3. **Direct before prompting.** Decide what the audience must see and in what order. Build a world-state model for space, subjects, props, light sources, movement axes, and continuity.
4. **Design segments and shots.** Treat a segment as a dramatic sequence and a shot as one uninterrupted viewpoint. Choose continuous staging, cuts or a mixed structure from performance, viewing order and spatial relations; there is no minimum shot count or fixed duration grid. Every cut must change what the audience can understand or experience. A deliberate long take needs no special exemption.
5. **Create and compile the director package.** Produce a `DIRECTOR_SHOT_PACKAGE` containing the segment objective, entry and exit states, world-state lock, shot order, timing, framing, camera, visible action, sound, cut motivation, and continuity handoff. When an approved studio submission exists, check it against the package and use it. For standalone production, only after this package is coherent may `references/storyboard-prompt-compiler.md` convert it into the approved five-column storyboard and six-module video prompt.
6. **Choose the production route.** Preserve the director timing and shot design. If one model call cannot reliably render the required internal shots, generate individual shots or smaller clusters and edit them into the designed segment. Never let a model's maximum duration redefine the dramatic timing.
7. **Generate real motion.** Produce actual video material. Reject static-frame motion, keyframe slideshows, or technical previews when the requested deliverable is a finished video.
8. **Select and assemble.** Judge takes by performance, identity, action, continuity, composition, and editability. Cut on motivated action, gaze, occlusion, object, sound, or information change. Add handles where the tool permits; do not concatenate fixed clip durations blindly.
9. **Build sound.** Integrate dialogue, performance breaths, environment, effects, transitions, silence, and music only when authorized. Make sound carry space, action, rhythm, and continuity rather than feeling pasted on.
10. **Watch, repair, and rewatch.** Review the entire film at normal speed for story and rhythm, then inspect continuity, artifacts and sound. Keep the last checked assembly before changing it. Fix the earliest responsible defect within the authorized generation/cost boundary, recheck the affected material and watch the final assembly. If a repair fails, restore the previous checked assembly; service failure, exhausted budget or missing evidence stops the loop with an honest incomplete result. Use [qualified-video-acceptance.md](references/qualified-video-acceptance.md).
11. **Deliver honestly.** Return the playable final video, its duration and format, the validation state, and any visible residual risk. If full-playback review or a hard gate is unavailable, report `未完成/待验证`; never call the result qualified.

## Enforce hard rules

- Do not start from prompt formatting. Start from what the audience must see.
- Do not equate a script paragraph, generation segment, and shot.
- Do not equate continuity with a fixed camera. Keep the world state fixed while recalculating screen projection after every camera change.
- Carry the selected audience information, environment activity and sound through compilation. Places keep operating during protagonist action; deliberate quiet and stable light remain valid. Do not add weather, crowds or plot sounds during compilation to fill fields.
- Do not count repeated crops, cosmetic zooms, or unchanged viewpoints as new effective shots.
- Do not declare success because files exist, durations match, prompts are complete, or individual clips pass technical checks.
- Do not deliver autonomous work that resembles independent single-shot demonstrations joined together.
- Do not claim a qualified final video without actually viewing the complete rendered file.

## Output Contract

Keep internal work concise and production-facing. For rendered films, lead with the playable video and one of these states:

- `合格成片`: every hard gate passed after full playback.
- `候选成片`: playable, but one or more visible quality judgments still await user review.
- `未完成/待验证`: generation, assembly, full playback, or a hard gate is incomplete.

Never substitute text, stills or a QC checklist for a requested video. A test clip fulfills an explicitly requested video-test scope; it does not prove an entire film or Skill has passed user acceptance. Explain the verified scope, and preserve user approval as a separate decision.
