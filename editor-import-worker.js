"use strict";

const editorImportTabs = new Set();
const editorRequests = new Set();
const IMAGE_BUDGET = 12 * 1024 * 1024;
const IMAGE_MIME = /^image\/(?:png|jpeg|gif|webp|avif|bmp)$/i;

async function readZhihuPage(url, windowId, signal) {
  const matching = (await chrome.tabs.query({ windowId, url: url + "*" })).find((tab) => zhihuArticleUrl(tab.url) === url);
  const owned = !matching;
  const tab = matching ?? await chrome.tabs.create({ windowId, url: "about:blank", active: false });
  let keep = false;
  try {
    signal.throwIfAborted();
    if (owned) {
      editorImportTabs.add(tab.id);
      await chrome.tabs.update(tab.id, { url });
    }
    const deadline = Date.now() + 24000;
    while (Date.now() < deadline) {
      signal.throwIfAborted();
      const current = await chrome.tabs.get(tab.id).catch(() => null);
      if (!current) throw new Error("知乎标签页已关闭。请重新导入。");
      if (zhihuArticleUrl(current.url) === url) {
        let article;
        try { article = await chrome.tabs.sendMessage(tab.id, { type: "extractForEditor", url }, { frameId: 0 }); }
        catch { /* The content script may still be loading. */ }
        if (article?.ok) return article;
        if (article?.error) {
          if (article.needsAttention) {
            keep = true;
            await chrome.tabs.update(tab.id, { active: true }).catch(() => {});
          }
          throw new Error(article.error);
        }
      } else if (current.status === "complete" && current.url && current.url !== "about:blank") {
        keep = true;
        await chrome.tabs.update(tab.id, { active: true }).catch(() => {});
        throw new Error("知乎页面已跳转。请在打开的标签页检查登录、访问权限或安全验证，再返回编辑器重试。");
      }
      await new Promise((resolve) => setTimeout(resolve, 350));
    }
    keep = true;
    await chrome.tabs.update(tab.id, { active: true }).catch(() => {});
    throw new Error("等待知乎正文超时。请在打开的标签页确认正文已显示，再返回编辑器重试。");
  } finally {
    if (owned && !keep) {
      const current = await chrome.tabs.get(tab.id).catch(() => null);
      if (current && (current.url === "about:blank" || zhihuArticleUrl(current.url) === url)) {
        await chrome.tabs.remove(tab.id).catch(() => {});
      }
    }
    if (!keep) editorImportTabs.delete(tab.id);
  }
}

async function fetchZhihuImage(address, remaining, signal, timeout) {
  const url = new URL(address);
  if (url.protocol !== "https:" || url.port || url.username || url.password ||
      !(url.hostname === "zhimg.com" || url.hostname.endsWith(".zhimg.com"))) return null;
  const response = await fetch(url, { credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
    signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]) });
  const mime = (response.headers.get("content-type") ?? "").split(";")[0].trim();
  if (!response.ok || !IMAGE_MIME.test(mime) || +response.headers.get("content-length") > remaining || !response.body) {
    await response.body?.cancel().catch(() => {});
    return null;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > remaining) {
      await reader.cancel().catch(() => {});
      return null;
    }
    for (let offset = 0; offset < value.length; offset += 8192) {
      chunks.push(String.fromCharCode(...value.subarray(offset, offset + 8192)));
    }
  }
  return size ? { size, url: `data:${mime};base64,${btoa(chunks.join(""))}` } : null;
}

async function downloadEditorImages(addresses, signal) {
  const images = [];
  const deadline = Date.now() + 12000;
  let remaining = IMAGE_BUDGET;
  for (const url of addresses) {
    signal.throwIfAborted();
    const time = deadline - Date.now();
    if (remaining <= 0 || time <= 0) break;
    const image = await fetchZhihuImage(url, remaining, signal, Math.min(time, 5000)).catch(() => null);
    if (!image) continue;
    remaining -= image.size;
    images.push({ url, dataUrl: image.url });
  }
  return images;
}

async function prepareEditorMarkdown(article, signal, progress) {
  if (typeof article.markdown !== "string" || article.markdown.length > 4 * 1024 * 1024) {
    throw new Error("知乎正文过大。请用提取器导出 ZIP 后再导入编辑器。");
  }
  const destinations = new Map();
  let remaining = IMAGE_BUDGET;
  let linkedImages = 0;
  const deadline = Date.now() + 12000;
  const images = Array.isArray(article.images) ? article.images : [];
  if (images.length) progress("正在准备图片…");
  for (const image of images) {
    signal.throwIfAborted();
    const time = deadline - Date.now();
    const result = remaining > 0 && time > 0
      ? await fetchZhihuImage(image.url, Math.min(remaining, 6 * 1024 * 1024), signal, Math.min(time, 4000)).catch(() => null)
      : null;
    if (result) remaining -= result.size;
    else linkedImages++;
    destinations.set(image.marker, result?.url ?? image.url.replace(/[()<>\s]/g, (part) => encodeURIComponent(part).replace(/[()]/g,
      (character) => character === "(" ? "%28" : "%29")));
  }
  const markdown = article.markdown.replace(/dadealbit-zhihu-image-\d+-[a-f\d-]+/g, (marker) => destinations.get(marker) ?? marker);
  return { title: article.title, markdown, linkedImages };
}

chrome.tabs.onRemoved.addListener((id) => editorImportTabs.delete(id));
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== EDITOR_IMPORT_CHANNEL) return;
  const sender = port.sender;
  const local = isLocalDadealbitEditor(sender?.url);
  if (sender?.frameId !== 0 || !sender.tab?.id || (!local && !isOnlineDadealbitEditor(sender.url))) {
    port.disconnect();
    return;
  }
  const editorTab = sender.tab.id;
  const controller = new AbortController();
  const send = (packet) => { if (!controller.signal.aborted) port.postMessage(packet); };
  port.onDisconnect.addListener(() => controller.abort());
  port.onMessage.addListener(async (message) => {
    if (editorRequests.has(editorTab)) {
      send({ type: "error", message: "此编辑器已在导入一篇知乎文档。" });
      return;
    }
    const url = zhihuArticleUrl(message?.url);
    const images = local ? zhihuImageUrls(message?.images) : null;
    if (!url && !images) {
      send({ type: "error", message: "无法识别知乎文章或图片地址。" });
      return;
    }
    editorRequests.add(editorTab);
    try {
      if (images) {
        send({ type: "result", images: await downloadEditorImages(images, controller.signal) });
        return;
      }
      send({ type: "progress", message: "正在读取知乎正文…" });
      const article = await readZhihuPage(url, sender.tab.windowId, controller.signal);
      const result = await prepareEditorMarkdown(article, controller.signal,
        (message) => send({ type: "progress", message }));
      send({ type: "result", url, ...result });
    } catch (error) {
      send({ type: "error", message: error.message || "无法从知乎读取这篇文档。" });
    } finally {
      editorRequests.delete(editorTab);
    }
  });
  send({ type: "ready" });
});
