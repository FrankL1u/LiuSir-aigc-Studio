"use strict";

// Assemble the viewing sequence in the order authored in the prompt index.
function filmSequence(row, E, C) {
  let groups = scenePromptGroups(row, E, C);
  if (!groups.length) {
    groups = C.shots.map(shot => ({
      label: "镜 " + shot.n, range: shot.n, shots: [shot], files: [], videos: [],
    }));
  }
  let end = 0;
  return groups.map(group => {
    const first = group.shots[0];
    const shotTotal = group.shots.reduce((sum, shot) => sum + shot.sec, 0);
    const seconds = group.seconds || shotTotal;
    const start = end;
    end += seconds;
    const scene = first?.scene || (group.sceneNumber ? "第 " + group.sceneNumber + " 场" : "");
    const take = first && C.clipByShot[first.id];
    const matchingCut = take && !take.cut.still && group.shots.every(shot => C.clipByShot[shot.id]?.cut.id === take.cut.id);
    const videos = group.videos?.length ? group.videos : matchingCut ? [take.path] : [];
    let shotStart = start;
    const shots = group.shots.map(shot => {
      const duration = shotTotal ? seconds * shot.sec / shotTotal : 0;
      const item = {shot, start:shotStart, seconds:duration};
      shotStart += duration;
      return item;
    });
    return {...group, start, seconds, scene, shots, videos,
      sourceIn: !group.videos?.length && matchingCut ? take.cut.in : 0};
  });
}

function studioFilmPage(row, E) {
  const cutPath = E.docs?.["剪辑单.md"] || row.studioDocs["剪辑单.md"];
  const previews = S.files.filter(file => file.path.startsWith(row.base + "/制作成果/分镜预演/") && /\.(?:png|mp4)$/i.test(file.path));
  const finals = [...new Set([E.media.film, ...row.flow.finals.map(file => file.path)].filter(Boolean))];
  return `<div class="wrap film-desk" data-view="film"><div class="head"><div><h2>剪辑与成片</h2><div class="sub" data-summary></div></div>
    <div class="actions">${cutPath ? `<a class="btn" href="#/file?${esc(query({path:cutPath}))}">查看剪辑单</a>` : ""}<button class="btn" data-rough disabled>串播回片</button></div></div>
    <div class="fd-work"><section class="fd-bin"><header><h3>片段序列</h3><small data-count></small></header><div class="fd-sequence"></div></section>
    <section class="fd-monitor" aria-label="当前片段预览"><header data-meta></header><div class="fd-screen"><div class="fd-still shot-landscape"></div>
    <video playsinline preload="metadata" hidden></video><span class="fd-badge"></span></div>
    <div class="fd-transport"><button data-prev aria-label="上一段">‹</button><button data-play aria-label="播放片段">▶</button><button data-next aria-label="下一段">›</button>
    <output data-clock></output><button class="fd-more" data-details>片段详情 ›</button></div></section></div>
    <section class="fd-timeline"><header><h3>剪辑时间线</h3><small>按计划时长排列</small><select aria-label="时间线缩放"><option value="60">1 分钟视窗</option><option value="30">30 秒视窗</option><option value="0">全片</option></select></header>
    <div class="fd-tracks"><div class="fd-labels"><small>时间码</small><b>V1　视频</b><b>T1　字幕字卡</b><b>A1　声音台词</b><b>A2　配乐</b></div>
    <div class="fd-scroll"><div class="fd-lanes"><div class="fd-ruler"></div><div class="fd-v"></div><div class="fd-t"></div><div class="fd-a"></div><div class="fd-m"></div><i class="fd-needle"></i></div></div></div>
    </section>
    <dialog class="asset-drawer fd-drawer" aria-label="剪辑详情"><header><h3></h3><button class="icon-btn" aria-label="关闭">${icon("close")}</button></header><div class="asset-drawer-content"></div></dialog>
    ${previews.length ? `<details class="file-group"><summary>分镜预演 · ${previews.length} 份</summary>${previews.map(file => fileRow(file)).join("")}</details>` : ""}
    ${finals.length ? `<details class="file-group"><summary>成片回看 · ${finals.length} 版</summary>${finals.map(path => `<figure class="group-player"><video src="${esc(mediaUrl(path))}" controls playsinline preload="none"></video><figcaption>${esc(fileLabel(path))}</figcaption></figure>`).join("")}</details>` : ""}
    </div>`;
}

function bindStudioFilm(view, row, E) {
  const root = view.querySelector(".film-desk");
  if (!root) return;
  const el = selector => root.querySelector(selector);
  const C = context(E), groups = filmSequence(row, E, C);
  const total = groups.at(-1) ? groups.at(-1).start + groups.at(-1).seconds : 0;
  const video = el(".fd-screen video"), still = el(".fd-still"), badge = el(".fd-badge");
  const dialog = el("dialog"), drawerBody = el(".asset-drawer-content");
  const count = groups.filter(g => !g.edit).length;
  const takeKey = "film-takes."+S.project+"."+row.id;
  const chosen = local.get(takeKey, {}) || {};
  const available = new Set(row.flow.clips.map(f => f.path));
  const takes = groups.map(g => (chosen[g.label] === "" || available.has(chosen[g.label])) ? chosen[g.label] : g.videos[0] || "");
  let selection = -1, time = 0, queue = null, shotId, seekOffset = 0;
  const name = g => g.label.split(" · ").slice(1).join(" · ") || g.label;
  const id = g => g.label.split(" · ")[0];
  const scale = seconds => 100 * seconds / (total || 1) + "%";
  function button(label, handler) {
    const node = document.createElement("button");
    node.type = "button"; node.textContent = label; node.onclick = handler;
    return node;
  }
  const rows = groups.map((g,i) => {
    if (g.scene && g.scene !== groups[i-1]?.scene) {
      const heading = document.createElement("h4");
      heading.textContent = [sceneShort(g.scene), placeOf(C,g.scene)].filter(Boolean).join(" · ");
      el(".fd-sequence").append(heading);
    }
    const b = button("", () => select(i));
    b.innerHTML = `<span>${String(i+1).padStart(2,"0")}</span><strong>${esc(name(g))}</strong><span>${num(g.seconds)} 秒</span>`;
    b.title = g.label;
    el(".fd-sequence").append(b);
    return b;
  });
  function block(track, i, start, duration, label, sub = "") {
    if (!(duration > 0)) return;
    const b = button(label, () => select(i,start)); b.title = label;
    if (sub) {const tag = document.createElement("small");tag.textContent = sub;b.prepend(tag)}
    b.dataset.index = i; b.style.left = scale(start); b.style.width = scale(duration);
    el(track).append(b);
  }
  function caption(shot) {
    return shot.screenText && !/^无/.test(shot.screenText) ? shot.screenText :
      shot.action?.match(/(?:字幕|字卡)[：:“「\s]*([^”」\n]+)[”」]/)?.[1] ||
      shot.action?.match(/(?:出|显示)?片名[《“]([^》”]+)[》”]/)?.[1] || "";
  }
  groups.forEach((g,i) => {
    if (!g.edit) block(".fd-v",i,g.start,g.seconds,name(g),id(g));
    for (const {shot,start,seconds} of g.shots) {
      const title = caption(shot);
      if (title) block(".fd-t",i,start,seconds,title);
      if (shot.sound && !/^(无|—)$/.test(shot.sound)) block(".fd-a",i,start,seconds,shot.sound);
    }
    if (g.edit && !g.shots.some(({shot}) => caption(shot))) block(".fd-t",i,g.start,g.seconds,name(g));
  });
  for (const music of E.musicPrompts || []) {
    const stamp = v => v.split(":").reduce((sum,p) => sum*60 + Number(p),0);
    const match = /(\d+:\d+(?:\.\d+)?)\s*[-–—~至]\s*(\d+:\d+(?:\.\d+)?)/.exec(music.range || "");
    if (!match) continue;
    const start = stamp(match[1]), end = Math.min(total,stamp(match[2]));
    const i = groups.findIndex(g => start >= g.start && start < g.start+g.seconds);
    if (i >= 0) block(".fd-m",i,start,end-start,music.title || music.id);
  }
  if (!el(".fd-m").children.length) el(".fd-m").textContent = "暂无已定位的配乐";
  el("[data-summary]").textContent = [C.scenes.length+" 场",C.shots.length+" 镜","计划时长 "+fmt(total)].join(" · ");
  const ready = () => takes.flatMap((path,i) => path && !groups[i].edit ? [i] : []);
  function countTakes() {
    const loaded = ready().length;
    el("[data-count]").textContent = `回片 ${loaded} / ${count}`;
    el("[data-rough]").disabled = loaded === 0;
  }
  function tick(){
    el("[data-clock]").textContent = fmt(Math.floor(time))+" / "+fmt(total);
    el(".fd-needle").style.left = scale(time);
    const scroll = el(".fd-scroll"), x = time/(total||1)*el(".fd-lanes").clientWidth;
    if(x<scroll.scrollLeft || x>scroll.scrollLeft+scroll.clientWidth-2) scroll.scrollLeft = Math.max(0,x-scroll.clientWidth*.15);
  }
  function zoom(){
    const span = Number(el("select").value) || total || 1;
    el(".fd-lanes").style.width = 100*Math.max(1,total/span)+"%";
    const ruler = el(".fd-ruler");ruler.replaceChildren();
    const step = Math.max(1,Math.ceil(Math.min(total||1,span)/10/5)*5);
    for(let t=0;t<total;t+=step){const marker=document.createElement("span");marker.textContent=fmt(t);marker.style.left=scale(t);ruler.append(marker)}
    tick();
  }
  function showRef(g) {
    const shot = (g.shots.find(s => time < s.start+s.seconds) || g.shots.at(-1))?.shot;
    if (shotId === shot?.id && still.hasChildNodes()) return;
    shotId = shot?.id;
    if (g.edit) {still.textContent = (shot && caption(shot)) || name(g);badge.textContent="后期剪辑预览";return}
    still.innerHTML = shot ? studioShotImage(row,C,shot) : "";
    if (!still.querySelector("img")) {still.textContent="视频待回片";badge.textContent="暂无回片";return}
    badge.textContent="分镜参考 · 视频待回片";applyCss(still);sizeBoardPanels(still);
  }
  function select(i, at=groups[i]?.start, continuing=false) {
    if (!groups[i]) return;
    if (!continuing) queue=null;
    video.pause();
    const g=groups[i], path=takes[i];
    time=at; selection=i; shotId=null; still.replaceChildren();
    rows.forEach((b,j)=>b.setAttribute("aria-pressed",String(i===j)));
    el(".fd-v").querySelectorAll("button").forEach(b=>b.classList.toggle("on",Number(b.dataset.index)===i));
    const bin=el(".fd-sequence"), target=rows[i].getBoundingClientRect(), box=bin.getBoundingClientRect();
    if(target.top<box.top || target.bottom>box.bottom) bin.scrollTop+=target.top-box.top;
    const position = [sceneShort(g.scene), g.range && "镜 " + g.range, fmt(g.start) + " – " + fmt(g.start + g.seconds)].filter(Boolean);
    el("[data-meta]").innerHTML = `<h3>${esc(name(g))}</h3><small>${esc(position.join(" · "))}</small>`;
    el("[data-prev]").disabled=i===0;el("[data-next]").disabled=i===groups.length-1;
    el("[data-play]").disabled=!path;el("[data-play]").textContent="▶";
    still.hidden=Boolean(path);video.hidden=!path;
    seekOffset=(path===g.videos[0]?g.sourceIn:0) || 0;
    const url=path ? mediaUrl(path) : "";
    if (url) {
      badge.textContent="视频回片";
      const target=seekOffset + time-g.start;
      video.onloadedmetadata=()=>{video.currentTime=Math.min(target,video.duration)};
      if(video.getAttribute("src")!==url) video.src=url;
      else if(video.readyState>=1) video.currentTime=Math.min(target,video.duration);
    } else {
      if(video.hasAttribute("src")){video.removeAttribute("src");video.load()}
      showRef(g);
    }
    tick();
  }
  function play(){
    const i=selection;
    video.play().catch(error=>{if(selection===i && error.name!=="AbortError"){queue=null;badge.textContent="视频无法播放，请检查素材格式"}});
  }
  function advance(){
    if(!queue || !root.isConnected)return;
    const next=queue.shift();
    if(next===undefined){queue=null;video.pause();return}
    select(next,groups[next].start,true);play();
  }
  video.ontimeupdate=()=>{
    if(video.paused || !groups[selection])return;
    const g=groups[selection], elapsed=Math.max(0,video.currentTime-seekOffset);
    time=g.start+Math.min(g.seconds || elapsed,elapsed);tick();
    if(g.seconds && elapsed>=g.seconds){video.pause();advance()}
  };
  video.onended=advance;
  video.onerror=()=>{if(video.hasAttribute("src")){queue=null;badge.textContent="视频无法播放，请检查素材格式"}};
  video.onplay=()=>{el("[data-play]").textContent="Ⅱ";el("[data-play]").ariaLabel="暂停"};
  video.onpause=()=>{el("[data-play]").textContent="▶";el("[data-play]").ariaLabel="播放片段"};
  el("[data-play]").onclick=()=>{
    if (!video.paused) {video.pause();return}
    const g=groups[selection];if(video.ended || (g.seconds && video.currentTime-seekOffset>=g.seconds))video.currentTime=seekOffset;
    play();
  };
  el("[data-prev]").onclick=()=>select(selection-1);el("[data-next]").onclick=()=>select(selection+1);
  el("select").onchange=zoom;
  el(".fd-ruler").onclick=e=>{
    const box=e.currentTarget.getBoundingClientRect();
    const pos=Math.max(0,Math.min(total-.001,total*(e.clientX-box.left)/box.width));
    const i=groups.findIndex(g=>pos>=g.start && pos<g.start+g.seconds);
    if(i>=0)select(i,pos);
  };
  function open(title,html){
    dialog.querySelector("h3").textContent=title;drawerBody.innerHTML=html;dialog.showModal();
  }
  dialog.querySelector("header button").onclick=()=>dialog.close();
  dialog.onclick=e=>{if(e.target===dialog && e.clientX<dialog.getBoundingClientRect().left)dialog.close()};
  el("[data-details]").onclick=()=>{
    const g=groups[selection];if(!g)return;
    open(name(g),`<p>${esc(id(g))} · 第 ${esc(g.range)} 镜 · ${num(g.seconds)} 秒</p><p>${esc(g.reason||"")}</p>
      ${g.files.map(path=>fileRow({path,type:"text"})).join("")}
      ${g.text ? `<div class="asset-prompt-box"><pre class="asset-prompt-text">${esc(g.text)}</pre></div>` : ""}
      ${!g.edit && row.flow.clips.length ? '<label>本组预览素材 <select data-take></select></label>' : ""}`);
    const picker=drawerBody.querySelector("[data-take]");
    if(picker){
      picker.add(new Option("待回片",""));for(const path of new Set([...g.videos,...row.flow.clips.map(f=>f.path)]))picker.add(new Option(fileLabel(path),path));
      picker.value=takes[selection];picker.onchange=()=>{takes[selection]=picker.value;chosen[g.label]=picker.value;local.set(takeKey,chosen);dialog.close();countTakes();select(selection)};
    }
  };
  el("[data-rough]").onclick = () => {
    queue = ready();
    advance();
  };
  zoom();countTakes();
  if(groups.length)select(0);
  else {
    still.textContent="尚无视频分组或分镜";badge.hidden=true;
    root.querySelectorAll(".fd-transport button").forEach(b=>b.disabled=true);
  }
}
