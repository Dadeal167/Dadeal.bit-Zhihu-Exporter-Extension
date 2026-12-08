(() => {
  "use strict";
  const local = isLocalDadealbitEditor(location.href);
  if (window !== window.top || (!local && !isOnlineDadealbitEditor(location.href))) return;
  let active = false;
  window.addEventListener("message", (event) => {
    if (event.source !== window || (!local && event.origin !== location.origin) ||
        event.data?.type !== EDITOR_IMPORT_CHANNEL || event.ports.length !== 1) return;
    const reply = event.ports[0];
    const url = zhihuArticleUrl(event.data.url);
    const images = local ? zhihuImageUrls(event.data.images) : null;
    if ((!url && !images) || active || !navigator.userActivation.isActive) {
      reply.postMessage({ type: "error", message: active ? "已有知乎提取任务正在进行。" : "请从编辑器中发起知乎导入或图片保存。" });
      reply.close();
      return;
    }
    let worker;
    try { worker = chrome.runtime.connect({ name: EDITOR_IMPORT_CHANNEL }); }
    catch {
      reply.postMessage({ type: "error", message: "扩展已重新加载。请刷新编辑器后重试。" });
      reply.close();
      return;
    }
    active = true;
    let finished = false;
    const stop = () => {
      if (finished) return;
      finished = true;
      active = false;
      window.removeEventListener("pagehide", stop);
      reply.close();
      worker.disconnect();
    };
    worker.onMessage.addListener((message) => {
      reply.postMessage(message);
      if (message.type === "ready") worker.postMessage(url ? { url } : { images });
      if (message.type === "result" || message.type === "error") stop();
    });
    worker.onDisconnect.addListener(() => {
      if (!finished) {
        reply.postMessage({ type: "error", message: "知乎提取器连接已中断。请刷新编辑器后重试。" });
        stop();
      }
    });
    reply.onmessage = (message) => { if (message.data?.type === "cancel") stop(); };
    window.addEventListener("pagehide", stop, { once: true });
  });
})();
