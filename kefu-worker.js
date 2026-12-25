const TG = env => (method, body) => fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
}).then(r => r.json());
const norm = c => typeof c === "string" ? { text: c } : (c || {});
const normId = v => String(v ?? "").trim();
const B = (text, callback_data) => ({ text, callback_data });
const cnTime = n => new Date(n + 8 * 3600000).toISOString().slice(0, 19).replace("T", " ");
const todayCN = (offset = 0) => cnTime(Date.now() - offset * 86400000).slice(0, 10);

function keyboard(c, priv) {
  return (c.rows || []).map(row => row.map(x => {
    const o = { text: x.text };
    if (x.icon_custom_emoji_id) o.icon_custom_emoji_id = x.icon_custom_emoji_id;
    if (x.style) o.style = x.style;
    const app = x.web_app?.url;
    if (x.action) o.callback_data = x.action;
    else if (app) { if (priv) o.web_app = { url: app }; else o.url = app; }
    else if (x.url) o.url = x.url;
    else if (x.callback_data) o.callback_data = x.callback_data;
    return o;
  }));
}

async function send(api, chat_id, c, priv, editId) {
  const reply_markup = { inline_keyboard: keyboard(c, priv) };
  const m = c.media, text = c.text || "";
  if (editId) {
    const base = { chat_id, message_id: editId, reply_markup };
    const r = m
      ? await api("editMessageMedia", { ...base, media: { type: m.type, media: m.id, caption: text, caption_entities: c.entities } })
      : await api("editMessageText", { ...base, text: text || "（还没设置文本）", entities: c.entities });
    if (r.ok || r.description?.includes("not modified")) return r;
    await api("deleteMessage", { chat_id, message_id: editId });
  }
  if (m) {
    const method = { photo: "sendPhoto", animation: "sendAnimation", video: "sendVideo" }[m.type];
    return api(method, { chat_id, [m.type]: m.id, caption: text, caption_entities: c.entities, reply_markup });
  }
  return api("sendMessage", { chat_id, text: text || "（还没设置文本）", entities: c.entities, reply_markup });
}

function showRows(rows = []) {
  const word = { cancelmsg: "delete", welcome: "welcome" };
  const color = { danger: " #red", success: " #green", primary: " #blue" };
  return rows.map(r => r.map(x => x.text + " - " + (x.web_app ? "app:" + x.web_app.url : x.url || word[x.action] || x.action || x.callback_data)
    + (color[x.style] || "")).join(" | ")).join("\n");
}

function parseRows(text, entities = []) {
  let pos = 0; const rows = [];
  for (const line of text.split("\n")) {
    let p = pos; pos += line.length + 1;
    if (!line.trim()) continue;
    const row = [];
    for (const part of line.split(/[|｜]/)) {
      const start = p; p += part.length + 1;
      const m = part.match(/^\s*(.+?)\s+-\s+(.+?)\s*$/);
      if (!m) return null;
      let label = m[1], value = m[2];
      const color = value.match(/\s+(#red|#红色|\(红\)|#green|#绿色|\(绿\)|#blue|#蓝色|\(蓝\))$/i);
      const btn = {};
      if (color) {
        btn.style = /red|红/i.test(color[1]) ? "danger" : /green|绿/i.test(color[1]) ? "success" : "primary";
        value = value.slice(0, color.index).trim();
      }
      const at = start + part.indexOf(label);
      const e = entities.find(e => e.type === "custom_emoji" && e.offset >= at && e.offset < at + label.length);
      if (e) {
        btn.icon_custom_emoji_id = e.custom_emoji_id;
        label = (label.slice(0, e.offset - at) + label.slice(e.offset - at + e.length)).trim() || " ·";
      }
      btn.text = label;
      if (/^https:\/\/\S+$/i.test(value)) btn.url = value;
      else if (/^app:https:\/\/\S+$/i.test(value)) btn.web_app = { url: value.slice(4) };
      else if (/^(delete|close|删除消息|删除)$/i.test(value)) btn.action = "cancelmsg";
      else if (/^(welcome|返回欢迎语|欢迎语)$/i.test(value)) btn.action = "welcome";
      else if (value.startsWith("box:") && value.length > 4) btn.action = "box:" + value.slice(4);
      else if (/^(edit|reply):.+/.test(value)) btn.action = value;
      else if (value.startsWith("notify:") && value.length > 7) btn.action = value;
      else if (/^(claim|done|tpl):.+/.test(value)) btn.action = value;
      else return null;
      if (btn.action && new TextEncoder().encode(btn.action).length > 64) return null;
      row.push(btn);
    }
    if (row.length) rows.push(row);
  }
  return rows.length ? rows : null;
}

// 查找客户点击的按钮显示文字
function findBtnText(rows, data) {
  for (const r of rows || []) {
    for (const b of r || []) {
      if ((b.action || b.callback_data) === data) return b.text;
    }
  }
  return data;
}

const userTag = u => {
  const name = [u?.first_name, u?.last_name].filter(Boolean).join(" ") || "用户";
  const uname = u?.username ? "@" + u.username : "无用户名";
  return `${name}（${uname}｜ID: ${u?.id}）`;
};

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url), api = TG(env);
    if (url.pathname === "/setup" && url.searchParams.get("key") === env.SECRET) {
      return Response.json(await api("setWebhook", {
        url: url.origin,
        secret_token: env.SECRET,
        allowed_updates: ["message", "callback_query", "channel_post"]
      }));
    }
    if (request.headers.get("X-Telegram-Bot-Api-Secret-Token") !== env.SECRET) {
      return new Response("unauthorized", { status: 401 });
    }

    let update;
    try {
      update = await request.json();
    } catch {
      return new Response("bad_json", { status: 400 });
    }

    const ok = new Response("ok");
    if (update.update_id) {
      const dedupKey = `dedup:${update.update_id}`;
      if (await env.KV.get(dedupKey)) return ok;
      const putDedup = env.KV.put(dedupKey, "1", { expirationTtl: 600 });
      if (ctx?.waitUntil) ctx.waitUntil(putDedup);
      else await putDedup;
    }

    const cb = update.callback_query;
    const msg = cb ? cb.message : (update.message || update.channel_post);
    if (!msg) return ok;

    const chat = normId(msg.chat.id);
    const text = cb ? "" : (msg.text || "");
    const say = (t, kb) => api("sendMessage", { chat_id: chat, text: t, ...(kb ? { reply_markup: { inline_keyboard: kb } } : {}) });
    const rawCfg = (await env.KV.get("cfg", "json")) || {};
    const cfg = {
      welcome: "你好，欢迎！请直接发送你的问题。",
      kw: {},
      admins: [],
      tpl: {
        greet: "您好，请问有什么可以帮您？",
        wait: "正在为您核实，请稍等片刻。",
        done: "本次问题已处理完成，如还有需要请随时留言。"
      },
      ...rawCfg
    };
    const welcome = { ...norm(cfg.welcome), rows: cfg.welcome?.rows || cfg.buttons || [] };
    const owners = String(env.ADMIN_ID || "").split(/[,，\s]+/).map(normId).filter(Boolean);
    const cfgAdmins = Array.isArray(cfg.admins) ? cfg.admins.map(normId).filter(Boolean) : [];
    const admins = [...new Set([...owners, ...cfgAdmins])];
    const isAdmin = id => admins.includes(normId(id));
    const save = async () => {
      const latest = (await env.KV.get("cfg", "json")) || {};
      const mergedAdmins = [...new Set([
        ...(Array.isArray(latest.admins) ? latest.admins.map(normId).filter(Boolean) : []),
        ...cfgAdmins,
        ...(Array.isArray(cfg.admins) ? cfg.admins.map(normId).filter(Boolean) : [])
      ])];
      const next = {
        ...latest,
        ...cfg,
        admins: mergedAdmins
      };
      delete next.buttons;
      await env.KV.put("cfg", JSON.stringify(next));
    };
    const getG = id => env.KV.get("g:" + id, "json");
    const putG = (id, g) => env.KV.put("g:" + id, JSON.stringify(g));
    const actor = cb ? cb.from : msg.from;
    const actorId = normId(actor?.id);

    // 只替换管理员自己写进文本的变量
    const render = (content, user = actor) => {
      const template = content.text || "";
      if (!/\{(id|username|name)\}/.test(template)) return content;
      const vars = {
        id: user?.id || "",
        username: user?.username ? "@" + user.username : "无用户名",
        name: [user?.first_name, user?.last_name].filter(Boolean).join(" ") || "用户"
      };
      const fill = t => t.replace(/\{(id|username|name)\}/g, (_, k) => String(vars[k]));
      const entities = (content.entities || []).map(e => {
        const start = fill(template.slice(0, e.offset)).length;
        return { ...e, offset: start, length: fill(template.slice(0, e.offset + e.length)).length - start };
      });
      return { ...content, text: fill(template), entities };
    };

    // 记录用户统计（私聊用户）
    const seenUser = async id => {
      const day = todayCN(0);
      const u = await env.KV.get("u:" + id, "json");
      if (u?.last !== day) await env.KV.put("u:" + id, JSON.stringify({ first: u?.first || day, last: day }));
    };

    const getStats = async () => {
      const all = [];
      let cursor;
      do {
        const page = await env.KV.list({ prefix: "u:", ...(cursor ? { cursor } : {}) });
        for (const k of page.keys) {
          const u = await env.KV.get(k.name, "json");
          if (u) all.push(u);
        }
        cursor = page.list_complete ? null : page.cursor;
      } while (cursor);
      const count = f => all.filter(f).length;
      return {
        total: all.length,
        today: count(u => u.first === todayCN(0)),
        yesterday: count(u => u.first === todayCN(1)),
        a1: count(u => u.last === todayCN(0)),
        a7: count(u => u.last >= todayCN(6)),
        a30: count(u => u.last >= todayCN(29))
      };
    };

    // 通知所有管理员客户点了哪个按钮
    const notifyAdminsClick = async (btnText, user, action) => {
      const label = action.startsWith("notify:") ? action.slice(7) : btnText;
      const tip = `📌 客户点击了按钮\n客户：${userTag(user)}\n按钮：${btnText}${action.startsWith("notify:") ? `\n标签：${label}` : ""}\n时间：${cnTime(Date.now())}（北京时间）\n\n直接回复此消息即可联系该客户`;
      for (const a of admins) {
        await api("sendMessage", {
          chat_id: a,
          text: tip,
          reply_markup: { inline_keyboard: [[B("来自：" + (user?.first_name || "用户"), String(user?.id))]] }
        });
      }
    };

    // 纯净转发客户消息给管理员（不附带额外信息卡片），并记录 KV 路由映射
    const forwardToAdmins = async (m, user) => {
      let sent = false;
      for (const a of admins) {
        const f = await api("forwardMessage", { chat_id: a, from_chat_id: chat, message_id: m.message_id });
        const targetMsgId = f.ok ? f.result?.message_id : null;
        if (f.ok && targetMsgId) {
          await env.KV.put(`fwd:${a}:${targetMsgId}`, String(user.id), { expirationTtl: 86400 * 7 });
          sent = true;
        } else {
          const c = await api("copyMessage", { chat_id: a, from_chat_id: chat, message_id: m.message_id });
          if (c.ok && c.result?.message_id) {
            await env.KV.put(`fwd:${a}:${c.result.message_id}`, String(user.id), { expirationTtl: 86400 * 7 });
            sent = true;
          }
        }
      }
      return sent;
    };

    let menuId = cb ? msg.message_id : null;
    const show = async (t, kb = [], entities, fresh) => {
      if (!fresh) menuId ??= Number(await env.KV.get("menu:" + chat)) || null;
      const r = await send(api, chat, { text: t, entities, rows: kb }, true, fresh ? null : menuId);
      const id = r.result?.message_id || menuId;
      if (id && isAdmin(chat)) await env.KV.put("menu:" + chat, String(id));
    };

    // 客服协作快捷按钮（认领 / 已处理 / 快捷话术 / 拉黑切换）
    if (cb && /^(claim|done|ban|tpl):/.test(cb.data || "")) {
      if (!isAdmin(actorId)) {
        await api("answerCallbackQuery", { callback_query_id: cb.id, text: "无权限操作", show_alert: true });
        return ok;
      }
      const d = cb.data;
      if (/^(claim|done|ban):(\d+)$/.test(d)) {
        const [, kind, uid] = d.match(/^(claim|done|ban):(\d+)$/);
        if (kind === "ban") {
          const isBan = await env.KV.get("ban:" + uid);
          if (isBan) {
            await env.KV.delete("ban:" + uid);
            await api("answerCallbackQuery", { callback_query_id: cb.id, text: "已解除拉黑", show_alert: false });
          } else {
            await env.KV.put("ban:" + uid, "1");
            await api("answerCallbackQuery", { callback_query_id: cb.id, text: "已拉黑客户", show_alert: false });
          }
          return ok;
        }
        const key = `${kind}:${uid}`;
        const cur = await env.KV.get(key, "json");
        if (kind === "claim" && cur && cur.by !== actorId) {
          await api("answerCallbackQuery", { callback_query_id: cb.id, text: `已被 ${cur.name || cur.by} 认领`, show_alert: true });
          return ok;
        }
        await env.KV.put(key, JSON.stringify({ by: actorId, name: actor?.first_name || actorId, at: Date.now() }), { expirationTtl: 86400 * 7 });
        await api("answerCallbackQuery", { callback_query_id: cb.id, text: kind === "claim" ? "已认领" : "已标记处理", show_alert: false });
        return ok;
      }
      if (d.startsWith("tpl:")) {
        const name = d.slice(4);
        const tplText = cfg.tpl?.[name];
        if (!tplText) {
          await api("answerCallbackQuery", { callback_query_id: cb.id, text: "话术不存在", show_alert: true });
          return ok;
        }
        const replyMsgId = msg.reply_to_message?.message_id || msg.message_id;
        const target = await env.KV.get(`fwd:${chat}:${replyMsgId}`);
        if (target) {
          await api("sendMessage", { chat_id: target, text: tplText });
          await api("answerCallbackQuery", { callback_query_id: cb.id, text: "已发送快捷话术", show_alert: false });
        } else {
          await say("快捷话术（" + name + "）：\n" + tplText);
          await api("answerCallbackQuery", { callback_query_id: cb.id, text: "已输出话术", show_alert: false });
        }
        return ok;
      }
    }

    // 客户可点的按钮
    if (cb && /^(box:|edit:|reply:|notify:|cancelmsg$|welcome$|noop$)/.test(cb.data || "")) {
      const d = cb.data, priv = msg.chat.type === "private";
      const answer = (t, alert = true) => api("answerCallbackQuery", { callback_query_id: cb.id, ...(t ? { text: t.slice(0, 200), show_alert: alert } : {}) });
      if (d === "noop") { await answer("", false); return ok; }
      if (await env.KV.get("ban:" + cb.from.id)) { await answer("", false); return ok; }
      if (priv) await seenUser(String(cb.from.id));

      // 记录客户点了哪个按钮（只要不是管理员自己点菜单）
      const clickedText = findBtnText(msg.reply_markup?.inline_keyboard, d);
      if (priv && !isAdmin(cb.from.id) && d !== "cancelmsg") {
        await notifyAdminsClick(clickedText, cb.from, d);
      }

      if (d.startsWith("box:")) {
        await answer(d.slice(4), true);
      } else if (d.startsWith("notify:")) {
        await answer("已通知客服，请直接发送你的问题或需求", true);
      } else if (d === "welcome") {
        if (!priv) await answer("请私聊机器人使用");
        else { await answer("", false); await send(api, chat, render(welcome, cb.from), true); }
      } else if (d === "cancelmsg") {
        if (!priv && !isAdmin(cb.from.id)) await answer("只有管理员能删除");
        else { await answer("", false); await api("deleteMessage", { chat_id: chat, message_id: msg.message_id }); }
      } else {
        const i = d.indexOf(":"), mode = d.slice(0, i);
        const found = d.slice(i + 1).split(/[,，]/).map(x => x.trim()).filter(x => Object.prototype.hasOwnProperty.call(cfg.kw, x));
        await answer(found.length ? "" : "自动回复不存在", !found.length);
        for (let n = 0; n < found.length; n++) {
          await send(api, chat, render(norm(cfg.kw[found[n]]), cb.from), priv, mode === "edit" && n === 0 ? msg.message_id : null);
        }
      }
      return ok;
    }

    // 群组 & 频道消息处理
    if (msg.chat.type !== "private") {
      const cmd = text.split("@")[0];
      const isChannel = msg.chat.type === "channel";
      const from = isChannel ? null : normId(update.message?.from?.id);
      if (cmd === "/bind" && (isChannel || isAdmin(from))) {
        await putG(chat, { ...(await getG(chat)), title: msg.chat.title || chat, isChannel });
        await say("绑定成功，请私聊机器人发 /start 管理");
      } else if (!isChannel && text) {
        const key = Object.keys(cfg.kw).find(k => text.includes(k));
        if (key && await getG(chat)) await send(api, chat, render(norm(cfg.kw[key]), msg.from), false);
      }
      return ok;
    }

    await seenUser(chat);

    const home = (note = "") => show((note ? note + "\n\n" : "") + "客服管理面板", [
      [B("欢迎语", "w"), B("自动回复", "r")],
      [B("广播消息", "bc"), B("用户统计", "stats")],
      [B("群组/频道(定时)", "g"), B("管理员", "a")],
      [B("快捷话术", "tpl_menu"), B("协作状态", "ops_help")]
    ]);
    const editor = (title, id, extra = []) => show(title, [
      [B("编辑文本", id + ":t"), B("编辑按钮", id + ":b")],
      [B("图片/GIF", id + ":m")],
      [B("预览", id + ":p"), ...extra],
      [B("返回", "home")]
    ]);
    const keys = Object.keys(cfg.kw);
    const rule = i => editor("关键词：" + keys[i], "k:" + i, [B("删除", "k:" + i + ":d")]);
    const groupMenu = async id => {
      const g = await getG(id);
      if (!g) return show("群组/频道不存在", [[B("返回", "g")]]);
      return show(`${g.title}\n类型：${g.isChannel ? "频道" : "群组"}\n定时：${g.every ? "每 " + g.every + " 分钟" : "未开启"}`, [
        [B("立即发送消息", `g:${id}:s`)],
        [B("定时文本", `g:${id}:t`), B("定时按钮", `g:${id}:b`)],
        [B("图片/GIF", `g:${id}:m`)],
        [B("设置间隔并开启", `g:${id}:n`), B("停止定时", `g:${id}:x`)],
        [B("预览", `g:${id}:p`), B("删除绑定", `g:${id}:d`)],
        [B("返回", "g")]
      ]);
    };
    const ask = async (state, t) => { await env.KV.put("st:" + chat, state); await show(t, [[B("取消", "home")]]); };
    const ASK = {
      t: "请发送文本（可带会员表情，支持变量 {id} {username} {name}）",
      b: "发送完整按钮列表（会替换原来的），一行一排，同排用 | 隔开：\n名称 - https链接\n名称 - app:https小程序链接\n名称 - box:弹窗内容\n名称 - edit:关键词（原地切换并通知管理员）\n名称 - reply:关键词（发新消息并通知管理员）\n名称 - notify:咨询标签（只弹窗并通知管理员）\n名称 - welcome（返回欢迎语）\n名称 - delete（删除消息）\n末尾可加 #red #green #blue；发 off 清空",
      m: "请发送图片、GIF 或视频；发 off 移除",
      s: "请发送要发到群组/频道的消息",
      n: "请发送间隔分钟数（最少 5）",
      bc: "请发送要广播给所有私聊用户的消息（支持文字、图片、GIF、视频）"
    };
    const current = async (type, id) => type === "w" ? welcome.rows : type === "k" ? norm(cfg.kw[keys[id]]).rows : (await getG(id))?.rows;
    const askEdit = async (state, type, id, act) => ask(state, ASK[act] + (act === "b" ? "\n\n当前按钮（可复制修改）：\n" + (showRows(await current(type, id)) || "无") : ""));

    // 管理员按钮回调
    if (cb) {
      if (!isAdmin(chat) || !isAdmin(actorId)) {
        await api("answerCallbackQuery", {
          callback_query_id: cb.id,
          text: "无管理面板权限，请联系主管理员确认 ID",
          show_alert: true
        });
        return ok;
      }
      await api("answerCallbackQuery", { callback_query_id: cb.id });
      const d = cb.data, [type, id, act] = d.split(":");
      await env.KV.delete("st:" + chat);

      if (/^\d+$/.test(d)) await say("客户ID：" + d);
      else if (d === "home") await home();
      else if (d === "tpl_menu") {
        const entries = Object.entries(cfg.tpl || {});
        const kb = entries.map(([k, v]) => [B(`${k}: ${String(v).slice(0, 18)}`, "tpl_edit:" + k)]);
        kb.push([B("➕ 新增/修改话术", "tpl_add")], [B("返回", "home")]);
        await show("快捷话术管理（格式：名称:内容）", kb);
      } else if (d === "tpl_add") await ask("tpl_add", "请发送快捷话术，格式：\n名称:回复内容\n例如：greet:您好，有什么可以帮您？");
      else if (d.startsWith("tpl_edit:")) {
        const name = d.slice(9);
        await ask("tpl_set:" + name, `当前 ${name}：\n${cfg.tpl?.[name] || "无"}\n\n请发送新内容（发 off 删除）：`);
      } else if (d === "ops_help") {
        await show("协作功能说明\n\n• 转发消息已去掉额外卡片，直接回复转发消息即可回客户\n• 按钮前缀支持：claim:<id> 认领、done:<id> 已处理、ban:<id> 拉黑切换、tpl:<名称> 快捷话术", [[B("返回", "home")]]);
      } else if (d === "w") await editor("欢迎语", "w:0");
      else if (d === "r") await show("自动回复", [...keys.map((k, i) => [B(k, "k:" + i)]), [B("➕ 添加关键词", "ra")], [B("返回", "home")]]);
      else if (d === "ra") await ask("ra", "请发送关键词");
      else if (d === "bc") await ask("bc", ASK.bc);
      else if (d === "stats") {
        const t = await getStats();
        await show(`用户统计（北京时间）\n累计人数：${t.total}\n今日新增：${t.today}\n昨日新增：${t.yesterday}\n今日活跃：${t.a1}\n7天活跃：${t.a7}\n30天活跃：${t.a30}`, [[B("刷新", "stats"), B("返回", "home")]]);
      } else if (d === "g") {
        const rows = [];
        for (const k of (await env.KV.list({ prefix: "g:" })).keys) {
          const g = await env.KV.get(k.name, "json");
          rows.push([B((g?.isChannel ? "📢 " : "👥 ") + (g?.title || k.name), k.name)]);
        }
        await show(rows.length ? "选择群组/频道" : "先把机器人拉进群/频道设为管理员，再发送 /bind", [...rows, [B("返回", "home")]]);
      } else if (d === "a") {
        if (!owners.includes(actorId)) await show("只有主管理员能改", [[B("返回", "home")]]);
        else await ask("a", "当前管理员：\n" + admins.join("\n") + "\n\n让对方给机器人发 /id，把数字发给我即添加；已有的再发一次即移除");
      } else if (type === "k" && keys[id] !== undefined) {
        if (!act) await rule(id);
        else if (act === "d") { delete cfg.kw[keys[id]]; await save(); await home("已删除"); }
        else if (act === "p") await send(api, chat, render(norm(cfg.kw[keys[id]]), cb.from), true);
        else await askEdit(d, type, id, act);
      } else if (type === "w") {
        if (act === "p") await send(api, chat, render(welcome, cb.from), true);
        else await askEdit(d, type, id, act);
      } else if (type === "g") {
        const g = await getG(id);
        if (!act) await groupMenu(id);
        else if (!g) await say("群组/频道不存在");
        else if (act === "p") await send(api, chat, render(g, cb.from), true);
        else if (act === "x") { await putG(id, { ...g, every: 0 }); await groupMenu(id); }
        else if (act === "d") { await env.KV.delete("g:" + id); await home("已移除绑定"); }
        else await askEdit(d, type, id, act);
      }
      return ok;
    }

    if (text === "/id") { await say("你的ID：" + chat); return ok; }

    // 管理员发消息处理
    if (isAdmin(chat)) {
      const replyMsgId = msg.reply_to_message?.message_id;
      const kvTarget = replyMsgId ? await env.KV.get(`fwd:${chat}:${replyMsgId}`) : null;
      const btnTarget = msg.reply_to_message?.reply_markup?.inline_keyboard?.[0]?.[0]?.callback_data;
      const target = kvTarget || (/^\d+$/.test(btnTarget || "") ? btnTarget : null);
      if (target) {
        if (text === "/ban") { await env.KV.put("ban:" + target, "1"); await say("已拉黑客户：" + target); }
        else if (text === "/unban") { await env.KV.delete("ban:" + target); await say("已解除拉黑：" + target); }
        else {
          const r = await api("copyMessage", { chat_id: target, from_chat_id: chat, message_id: msg.message_id });
          await say(r.ok ? "已回复客户 " + target : "发送失败：" + r.description);
        }
        return ok;
      }

      const state = await env.KV.get("st:" + chat);
      if (!state || text === "/start" || text === "/cancel") {
        await env.KV.delete("st:" + chat);
        if (text === "/start") { await env.KV.delete("menu:" + chat); menuId = null; }
        await home();
        return ok;
      }
      const [type, id, act] = state.split(":");
      const finish = () => env.KV.delete("st:" + chat);

      if (state === "bc") {
        await finish();
        let okCnt = 0, failCnt = 0, cursor;
        do {
          const page = await env.KV.list({ prefix: "u:", ...(cursor ? { cursor } : {}) });
          for (const k of page.keys) {
            const uid = k.name.slice(2);
            const r = await api("copyMessage", { chat_id: uid, from_chat_id: chat, message_id: msg.message_id });
            if (r.ok) okCnt++; else failCnt++;
          }
          cursor = page.list_complete ? null : page.cursor;
        } while (cursor);
        await home(`广播完成：成功 ${okCnt}，失败 ${failCnt}`);
        return ok;
      }

      if (state === "tpl_add") {
        const idx = text.search(/[:：]/);
        const name = idx > 0 ? text.slice(0, idx).trim() : "";
        const val = idx > 0 ? text.slice(idx + 1).trim() : "";
        if (!name || !val) { await say("格式不对，请发：名称:内容"); return ok; }
        cfg.tpl = { ...(cfg.tpl || {}), [name]: val };
        await save(); await finish(); await home("已保存话术：" + name);
        return ok;
      }

      if (state.startsWith("tpl_set:")) {
        const name = state.slice(8);
        cfg.tpl = { ...(cfg.tpl || {}) };
        if (text.trim() === "off") delete cfg.tpl[name];
        else cfg.tpl[name] = text;
        await save(); await finish(); await home(text.trim() === "off" ? "已删除话术" : "已更新话术");
        return ok;
      }

      if (act === "s") {
        const r = await api("copyMessage", { chat_id: id, from_chat_id: chat, message_id: msg.message_id });
        await finish();
        await say(r.ok ? "已发到群组/频道" : "发送失败：" + r.description);
        return ok;
      }

      const media = msg.animation ? { type: "animation", id: msg.animation.file_id }
        : msg.photo ? { type: "photo", id: msg.photo.at(-1).file_id }
        : msg.video ? { type: "video", id: msg.video.file_id } : null;
      if (act === "m" ? !(media || text === "off") : !text) {
        await say(act === "m" ? "请发图片、GIF、视频，或 off" : "这里请发文字");
        return ok;
      }

      const apply = c => {
        if (act === "m") return text === "off" ? { ...c, media: null } : { ...c, media, ...(msg.caption ? { text: msg.caption, entities: msg.caption_entities || [] } : {}) };
        if (act === "t") return { ...c, text, entities: msg.entities || [] };
        if (text === "off") return { ...c, rows: [] };
        const rows = parseRows(text, msg.entities);
        return rows && { ...c, rows };
      };
      const bad = () => say("格式不对，例如：\n联系人工 - notify:人工咨询\n官网 - https://example.com");

      if (state === "ra") {
        const k = text.trim();
        cfg.kw[k] = norm(cfg.kw[k]); await save(); await finish();
        await rule(Object.keys(cfg.kw).indexOf(k));
      } else if (state === "a") {
        const t = normId(text);
        if (!/^\d+$/.test(t)) await say("请发纯数字ID");
        else {
          const had = cfgAdmins.includes(t);
          cfg.admins = [...new Set(had ? cfgAdmins.filter(x => x !== t) : [...cfgAdmins, t])];
          await save(); await finish(); await home(had ? "已移除" : "已添加");
        }
      } else if (type === "w") {
        const c = apply(welcome);
        if (!c) await bad();
        else { cfg.welcome = c; delete cfg.buttons; await save(); await finish(); await editor("欢迎语已保存", "w:0"); }
      } else if (type === "k" && keys[id] !== undefined) {
        const c = apply(norm(cfg.kw[keys[id]]));
        if (!c) await bad();
        else { cfg.kw[keys[id]] = c; await save(); await finish(); await rule(id); }
      } else if (type === "g") {
        const g = await getG(id);
        if (!g) { await finish(); await home(); }
        else if (act === "n") {
          if (!(Number.isInteger(+text) && +text >= 5)) await say("请发 5 以上的整数");
          else if (!g.text) { await finish(); await say("请先设置定时文本"); await groupMenu(id); }
          else { await putG(id, { ...g, every: +text, last: 0 }); await finish(); await say("定时已开启"); await groupMenu(id); }
        } else {
          const c = apply(g);
          if (!c) await bad();
          else { await putG(id, c); await finish(); await groupMenu(id); }
        }
      }
      return ok;
    }

    // 普通客户发消息
    if (await env.KV.get("ban:" + chat)) return ok;
    if (text.startsWith("/start")) {
      await send(api, chat, render(welcome, msg.from), true);
      return ok;
    }
    const key = keys.find(k => text.includes(k));
    if (key) await send(api, chat, render(norm(cfg.kw[key]), msg.from), true);
    const sent = await forwardToAdmins(msg, msg.from);
    if (!sent) await say("暂时无法送达，请稍后再试。");
    return ok;
  },

  async scheduled(event, env) {
    const api = TG(env);
    for (const { name } of (await env.KV.list({ prefix: "g:" })).keys) {
      const g = await env.KV.get(name, "json");
      if (!g?.every || Date.now() - g.last < g.every * 60000 - 30000) continue;
      const chat_id = name.slice(2);
      const r = await send(api, chat_id, g, false);
      if (!r.ok) continue;
      if (g.lastMsg) await api("deleteMessage", { chat_id, message_id: g.lastMsg });
      await env.KV.put(name, JSON.stringify({ ...g, last: Date.now(), lastMsg: r.result.message_id }));
    }
  }
};
